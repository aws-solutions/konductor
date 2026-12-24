// SPDX-License-Identifier: Apache-2.0
//! The ports the runner reaches the world through. The core defines them and the adapters crate implements them.

use std::collections::BTreeMap;
use std::sync::atomic::AtomicBool;
use std::time::Duration;

use crate::events::ConsoleTap;
use crate::input::UserLines;
use crate::json::{self, Json};
use crate::time::{format_timestamp, is_run_id, parse_timestamp};

/// A port that could not do its work, such as a file that could not be written. The text is for a person.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PortError(pub String);

/// The time. Tests use a simulated one, so a session's duration takes no real time.
pub trait Clock {
    /// Milliseconds since the Unix epoch.
    fn now_ms(&self) -> u64;

    /// Milliseconds on a clock that a suspend or a step of the wall clock does not move by more than the time that
    /// passed, from an origin of its own. The wait of a gate is counted on it. The default is the wall clock, which a
    /// clock with no better one may keep.
    fn monotonic_ms(&self) -> u64 {
        self.now_ms()
    }

    /// Lets `ms` milliseconds pass. A real clock sleeps. A simulated one moves forward at once, so a wait of an hour
    /// takes no time in a test. A clock has no default for it, because one that let no time pass would hold a wait for
    /// ever.
    fn pause(&self, ms: u64);
}

/// A borrowed clock is a clock, so a test can give one clock to the launcher it moves and to the code that reads it.
impl<T: Clock + ?Sized> Clock for &T {
    fn now_ms(&self) -> u64 {
        (**self).now_ms()
    }

    fn monotonic_ms(&self) -> u64 {
        (**self).monotonic_ms()
    }

    fn pause(&self, ms: u64) {
        (**self).pause(ms);
    }
}

/// What a gate shows a source of answers when it starts.
#[derive(Debug, Clone, Copy)]
pub struct GateAsk<'a> {
    pub stage: &'a str,
    pub gate: &'a crate::model::Gate,
    /// The `outcome` of the stage, if it has one.
    pub outcome: Option<&'a str>,
    /// The outputs the stage declares, in file order, as names and paths: the questions of a `human_input` stage, or the
    /// note file of a review.
    pub outputs: &'a [(String, String)],
    /// The pass of the stage, from 1: a gate in a loop body is asked again on each pass.
    pub iteration: u32,
}

/// A person's answer to a gate. Typed text is data: it goes to a declared file and nowhere else.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GateAnswer {
    /// The answer to a `human_review`: `approve` or `reject`, and the note when the stage declares a note path.
    Review { approve: bool, note: Option<String> },
    /// The answers to a `human_input`: one text for each question, by the name of its output.
    Input { answers: BTreeMap<String, String> },
}

/// What a look at a waiting gate finds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GatePoll {
    /// No answer has come.
    Pending,
    /// An answer, whole. The runner writes no file until it has every answer.
    Answer(GateAnswer),
    /// The source of answers has closed, as input does at the end of a terminal's lines: nobody will answer.
    Closed,
    /// A signal came while the person was being asked, so the run is ending, as it does when a signal comes in a session.
    Interrupted,
}

/// What a source of answers does when a gate starts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GateOpen {
    /// The answer is known at once, as a script's is: the gate logs `passed` or `blocked` and never `waiting`.
    Answered(GateAnswer),
    /// A person will answer: the gate waits, and [`GateAnswers::poll`] is looked at while it does.
    Wait,
    /// There is nothing to ask and no usable answer: the gate is blocked with `NEEDS_PERSON`.
    Unusable,
}

/// Where the answers of the gates of a run come from. A run takes its answers where it was started: a script of the fake
/// harness, a terminal, or the canvas route of the server that started it.
pub trait GateAnswers {
    /// Called when a gate starts, before anything is written.
    fn open(&mut self, ask: &GateAsk<'_>) -> GateOpen;

    /// Called every [`crate::limits::GATE_LOOK_MS`] while a gate waits: the answer, once there is one. The first good
    /// answer wins.
    fn poll(&mut self, ask: &GateAsk<'_>) -> GatePoll;

    /// How long the runner pauses between two looks. A source whose `poll` already waits for part of the look takes
    /// that part off, so a look comes every [`crate::limits::GATE_LOOK_MS`] in all.
    fn pause_ms(&self) -> u64 {
        crate::limits::GATE_LOOK_MS
    }
}

/// No source of answers: every gate is blocked with `NEEDS_PERSON`.
#[derive(Debug, Default, Clone, Copy)]
pub struct NoAnswers;

impl GateAnswers for NoAnswers {
    fn open(&mut self, _: &GateAsk<'_>) -> GateOpen {
        GateOpen::Unusable
    }

    fn poll(&mut self, _: &GateAsk<'_>) -> GatePoll {
        GatePoll::Closed
    }
}

/// One agent session: a fresh headless session per agent stage (D21).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Session<'a> {
    pub stage: &'a str,
    pub agent: &'a str,
    pub prompt: &'a str,
    /// How long the session may run, across every turn. A real harness stops the session when it runs out.
    pub time_limit_ms: u64,
    /// Whether the stage's recipe turned on typed input (`typed_input`).
    pub typed_input: bool,
}

/// How a session ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionEnd {
    /// The session ended by itself with this exit status.
    Exited(i32),
    /// The harness stopped the session at its time limit.
    TimedOut,
    /// The session could not be started.
    NotStarted,
    /// The harness stopped the session because the owner was interrupted (Ctrl-C, SIGTERM or SIGHUP).
    Interrupted,
    /// The harness stopped the session because a stop was requested for the run.
    Stopped,
}

/// What a session gave back: how it ended, its final message, the tail of its standard error, the notes the harness
/// told the terminal about it and what it printed as it ran. The runner keeps all of it, cleaned, in the stage's
/// output file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionOutcome {
    pub end: SessionEnd,
    pub final_message: String,
    pub errors_tail: String,
    /// Whether the launcher dropped the start of the output that `final_message` is the end of. Its first line may
    /// then start inside a token, so the stage file leaves that line out and says so. `false` for a message the
    /// harness read whole, such as a Claude Code `result`.
    pub final_cut: bool,
    /// Whether the launcher dropped the start of standard error, as `final_cut` is for the final message.
    pub errors_cut: bool,
    pub notes: Vec<String>,
    /// What the session printed as it ran, in order. Empty for a harness that reads only the end of its output.
    pub stream: Vec<StreamRecord>,
    /// The `outputs` that each turn of a session with typed input reported, in first-seen order. The runner adds the
    /// last turn's to them, so a file an earlier turn wrote is not dropped. Empty for a session of one turn.
    pub turn_outputs: Vec<String>,
}

/// The kind of one [`StreamRecord`], named as the stage's output file names it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StreamKind {
    /// Text the agent wrote.
    Out,
    /// A tool the agent called, with a short summary of what it was called on.
    Tool,
    /// A line from the harness, such as an event it could not read.
    Note,
    /// Records were dropped here.
    Cut,
    /// A message a person typed to the agent while the stage ran.
    Input,
}

impl StreamKind {
    pub fn as_str(self) -> &'static str {
        match self {
            StreamKind::Out => "out",
            StreamKind::Tool => "tool",
            StreamKind::Note => "note",
            StreamKind::Cut => "cut",
            StreamKind::Input => "input",
        }
    }
}

/// One thing a session printed as it ran, cleaned by the harness. The runner cleans it again as it writes it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StreamRecord {
    pub kind: StreamKind,
    pub text: String,
}

/// A process group that a session runs in, with the start time of its leader. The pair identifies the group: a later
/// process that the system gave the same number has another start time. `started` is text that only the launcher that
/// wrote it reads. `deadline_ms` is the time the session's limit runs out, in milliseconds since the Unix epoch, when
/// the launcher knew one. The record keeps it to the whole second, and a record without it still reads. `marker` is the
/// token that the launcher put in the environment of the program as [`MARKER_VAR`], when it could: it is how a sweep
/// finds the members of a group whose leader has ended. A record without it, made before markers or where they are not
/// supported, reads as `None`. The token is a membership check, not a secret.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessGroup {
    pub pgid: u32,
    pub started: String,
    pub deadline_ms: Option<u64>,
    pub marker: Option<String>,
}

/// The environment variable that carries a launch's marker.
pub const MARKER_VAR: &str = "KONDUCTOR_SESSION_MARKER";

/// Whether `text` is a marker: 32 lower-case hex digits. A recorded marker that is anything else steers nothing, so a
/// state file that names any text cannot make a sweep match it.
pub fn is_marker(text: &str) -> bool {
    text.len() == 32 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

impl ProcessGroup {
    pub fn to_json(&self) -> Json {
        let mut object = Json::object();
        object.insert("pgid", Json::Number(u64::from(self.pgid)));
        object.insert("started", Json::str(&self.started));
        if let Some(ms) = self.deadline_ms {
            object.insert("deadline", Json::str(&format_timestamp(ms)));
        }
        if let Some(marker) = &self.marker {
            object.insert("marker", Json::str(marker));
        }
        object
    }

    pub fn from_json(value: &Json) -> Option<ProcessGroup> {
        let pgid = u32::try_from(value.get("pgid")?.as_u64()?).ok()?;
        let started = value.get("started")?.as_str()?.to_string();
        // An absent or unreadable deadline is none: it only adds a line to a message, so it never keeps a group from
        // being swept.
        let deadline_ms = value
            .get("deadline")
            .and_then(Json::as_str)
            .and_then(parse_timestamp);
        let marker = value
            .get("marker")
            .and_then(Json::as_str)
            .map(str::to_string);
        Some(ProcessGroup {
            pgid,
            started,
            deadline_ms,
            marker,
        })
    }
}

/// The program that runs each agent stage, such as Kiro CLI, Claude Code or the fake harness of the tests.
pub trait Harness {
    fn run_session(&mut self, session: &Session) -> SessionOutcome;

    /// Runs a session like [`Harness::run_session`] and calls `started` once, as soon as the session's process group
    /// exists and before the session ends, so the runner can record it. If `started` returns an error the group is not
    /// on record, so the harness stops the session and reports it as [`SessionEnd::NotStarted`]. A harness that starts
    /// no process never calls it, which is why the default does not.
    fn run_session_recorded(
        &mut self,
        session: &Session,
        started: &mut dyn FnMut(&ProcessGroup) -> Result<(), String>,
    ) -> SessionOutcome {
        let _ = started;
        self.run_session(session)
    }
}

/// What a look at one file of the project found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Probe {
    /// Nothing is there.
    Absent,
    /// A regular file inside the project. `modified_ns` is its modification time in nanoseconds since the Unix epoch,
    /// when the file system gives one. `hash` is its SHA-256 as hex, only if it was asked for and the file is small
    /// enough.
    File {
        size: u64,
        modified_ns: Option<u128>,
        hash: Option<String>,
    },
    /// Something is there that does not count as a file of the project: a link at the path or above it, a folder, a
    /// pipe, or a file that cannot be read. The text says which, for a message. The runner treats it as absent.
    Unusable(String),
}

/// The files of the project, as the evidence of a stage needs them (spec: "Stage result, Then the evidence").
pub trait ProjectFiles {
    /// Looks at the file at `path`, relative to the project root and following the path rules. Nothing is read through a
    /// link, and a pipe is never opened. The hash is computed only when the file is at most `max_hash_bytes` long, so a
    /// caller that wants no hash passes 0.
    fn probe(&mut self, path: &str, max_hash_bytes: u64) -> Probe;

    /// Whether a gate may write the file at `path`: the folder that holds it is there and can be written, no folder on
    /// the path is a link, and the file, if it is there, is no link and no folder. A file that is not there is fine,
    /// and a folder that is not there is not, because a gate makes none. `Err` says why not, in a sentence that holds
    /// no text of a person. The default is a project that takes no such file.
    fn check_gate_file(&mut self, _path: &str) -> Result<(), String> {
        Err("this project takes no file from a gate".to_string())
    }

    /// Writes `text` to the file at `path`, over the file that is there, under the rules of
    /// [`ProjectFiles::check_gate_file`] and never through a link. `Err` says why not, in a sentence that holds no text
    /// of a person.
    fn write_gate_file(&mut self, _path: &str, _text: &str) -> Result<(), String> {
        Err("this project takes no file from a gate".to_string())
    }
}

/// A program to start, and how long it may run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Launch<'a> {
    pub program: &'a str,
    pub args: &'a [String],
    /// The folder the program starts in.
    pub cwd: &'a str,
    /// How long it may run before it is stopped. The launcher holds the limit outside this process where it can, so
    /// that it lasts if this process is killed.
    pub time_limit_ms: u64,
    /// How much of its standard output to keep: the last this many bytes.
    pub keep_output_bytes: usize,
    /// How much of the start of its standard output to keep as well: the first this many bytes. 0 keeps none, which is
    /// what a caller that reads only the tail asks for.
    pub keep_head_bytes: usize,
    /// Whether standard error goes into the same stream as standard output, so that `output` holds both in the order
    /// the program wrote them and `errors` is empty. A caller that shows the last lines of what a program printed asks
    /// for it, so that the tail is what the program wrote last and not the end of one stream.
    pub merge_errors: bool,
    /// Where the program's standard input comes from. `None` gives it none, as `/dev/null`.
    pub input: Option<InputPipe<'a>>,
}

/// A launch that takes standard input: the launcher gives the writer of its pipe to this call once, right after the
/// program starts and before any of its output is read.
#[derive(Clone, Copy)]
pub struct InputPipe<'a>(pub &'a (dyn Fn(UserLines) + Sync));

impl std::fmt::Debug for InputPipe<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("InputPipe")
    }
}

impl PartialEq for InputPipe<'_> {
    fn eq(&self, other: &Self) -> bool {
        std::ptr::addr_eq(self.0, other.0)
    }
}

impl Eq for InputPipe<'_> {}

/// How a launched program ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LaunchEnd {
    /// It ended by itself. A program that a signal ended has the status 128 plus the signal, as a shell reports it.
    Exited(i32),
    /// It ran past its time limit and was stopped with its whole process group, by this process or by the program that
    /// holds the limit for it.
    TimedOut,
    /// It could not be started, or its process group could not be recorded. The text says why.
    NotStarted(String),
    /// It was stopped with its whole process group because the owner was interrupted.
    Interrupted,
    /// It was stopped with its whole process group because a stop was requested for the run.
    Stopped,
}

/// What a launched program gave back: how it ended, the tail of its standard output, optionally the head of it, and the
/// tail of its standard error. The error tail goes to the terminal and, cleaned, to the stage's output file. The caller
/// must not keep it in the run state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Launched {
    pub end: LaunchEnd,
    pub output: String,
    /// The first `keep_head_bytes` bytes of standard output, cut at a character boundary: a character that the cut
    /// splits is left out whole. Empty when `keep_head_bytes` is 0. It holds the start of the same output that `output`
    /// holds the end of, so a short output is in both.
    pub head: String,
    pub errors: String,
    /// Whether bytes of standard output were dropped, so that `output` is not all of it.
    pub output_cut: bool,
    /// Whether bytes of standard error were dropped, so that `errors` is not all of it.
    pub errors_cut: bool,
}

/// What a recorded process group is now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GroupState {
    /// No process is in it.
    Gone,
    /// It exists and its leader has the recorded start time.
    Matches,
    /// It exists but the process that leads it has another start time, so it is not the recorded group.
    Differs,
    /// It cannot be told. The text says why.
    Unknown(String),
}

/// A process that a sweep ended because it carried a launch's marker. The name is the command name the system reports,
/// cut to printable ASCII.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EndedMember {
    pub pid: u32,
    pub name: String,
}

/// A process that carries a launch's marker, is not in the recorded group and was not signalled. `started_ms` is the
/// time it started, in milliseconds since the Unix epoch, when the system could say.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LeftMember {
    pub pid: u32,
    pub name: String,
    pub started_ms: Option<u64>,
}

/// What the search for the members of a group by their marker did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MemberEnd {
    /// The search ran. `ended` lists the processes that carried the marker and were ended. `left` lists the processes
    /// that carry it, are not in the recorded group and were not signalled, because the launcher was not told to end
    /// such processes. `unreadable` counts the processes of this user whose environment could not be read, which were
    /// therefore not checked and not touched.
    Ended {
        ended: Vec<EndedMember>,
        left: Vec<LeftMember>,
        unreadable: usize,
    },
    /// The search ran and could not end every process that carries the marker. The text says why.
    Failed(String),
    /// This launcher or platform cannot search. The text says why.
    NotCovered(String),
}

/// Starts programs in their own process group, and ends groups. Each program is its own group leader, so that ending
/// the group ends everything the program started. The core defines the port and the adapters crate does the work.
pub trait ProcessLauncher {
    /// Starts the program in a new process group and calls `started` with the group right after the spawn. If
    /// `started` fails, the group is stopped and the result is [`LaunchEnd::NotStarted`]. Then it reads the program's
    /// standard output and error and waits for it. At the time limit it sends a terminate signal to the whole group,
    /// waits a grace period, then kills the group (spec: "Limits"). The program gets no standard input unless
    /// [`Launch::input`] asks for a pipe, and keeps no file that the caller holds open.
    fn launch(
        &mut self,
        launch: &Launch,
        started: &mut dyn FnMut(&ProcessGroup) -> Result<(), String>,
    ) -> Launched;

    /// Like [`ProcessLauncher::launch`], and gives each line the program writes to its standard output to `tap` as the
    /// program writes it, and closes the tap when it returns. A launcher that cannot do that gives no line.
    fn launch_tapped(
        &mut self,
        launch: &Launch,
        tap: &ConsoleTap,
        started: &mut dyn FnMut(&ProcessGroup) -> Result<(), String>,
    ) -> Launched {
        let launched = self.launch(launch, started);
        tap.close();
        launched
    }

    /// Whether `group` still exists, and whether it is the group that was recorded.
    fn group_state(&mut self, group: &ProcessGroup) -> GroupState;

    /// Sends a terminate signal to `group`, waits the grace period, then kills what is left. `Ok` once no process is
    /// in the group.
    fn end_group(&mut self, group: &ProcessGroup) -> Result<(), String>;

    /// Ends the processes of this user that carry `marker` in their environment and are still in the process group
    /// `pgid`, which is the case of a group whose leader has ended. A process that carries the marker but left the group
    /// (a daemon, a tmux server, a build daemon) is not signalled: it is reported in [`MemberEnd::Ended::left`], unless
    /// the launcher was told to end such processes too. `marker` has passed [`is_marker`]. It sends a terminate signal,
    /// waits the grace period, then kills what is left. A process whose environment cannot be read is never signalled,
    /// and is counted. A caller that stops a run that is still live does not call this; only the sweep of a run whose
    /// owner is dead does ([`crate::runner::sweep_abandoned`]).
    fn end_members(&mut self, marker: &str, pgid: u32) -> MemberEnd {
        let _ = (marker, pgid);
        MemberEnd::NotCovered(
            "this launcher cannot find the members of a session by marker".to_string(),
        )
    }
}

/// The run state of a workspace: one folder per run, each with one state document.
pub trait RunStore {
    /// Makes a new, empty run folder and gives its id, which starts with `prefix` and matches the run id pattern.
    fn reserve(&mut self, prefix: &str) -> Result<String, PortError>;
    /// Removes a run folder that [`RunStore::reserve`] made and nothing was written to.
    fn discard(&mut self, run_id: &str) -> Result<(), PortError>;
    /// Replaces the state document of a run as one step, so a reader never sees half of it. Only the holder of the
    /// workspace lock calls it, so no other writer is at work in any run folder at the same time. The one file that
    /// another process may make there is the stop marker, which has a name of its own.
    fn write_state(&mut self, run_id: &str, text: &str) -> Result<(), PortError>;
    /// The state document of a run, or `None` if it has none.
    fn read_state(&self, run_id: &str) -> Result<Option<String>, PortError>;
    /// The ids of every run folder.
    fn list(&self) -> Result<Vec<String>, PortError>;
    /// Keeps the exact text of the workflow that a run started from, next to its state. The runner calls it before the
    /// first state is written, so a run with a state has its copy. A store that keeps no copy leaves the default.
    fn write_workflow(&mut self, run_id: &str, text: &str) -> Result<(), PortError> {
        let _ = (run_id, text);
        Ok(())
    }
    /// The copy that [`RunStore::write_workflow`] kept, or `None` when the run has none, as a run from before copies
    /// were kept does not.
    fn read_workflow(&self, run_id: &str) -> Result<Option<String>, PortError> {
        let _ = run_id;
        Ok(None)
    }
    /// Keeps the value of each param a run started with, the goal included, apart from its state. The runner calls it
    /// once, before the first state is written. The values may hold secrets, so a store never logs them. A store that
    /// keeps none leaves the default.
    fn write_params(
        &mut self,
        run_id: &str,
        params: &BTreeMap<String, String>,
    ) -> Result<(), PortError> {
        let _ = (run_id, params);
        Ok(())
    }
    /// The values that [`RunStore::write_params`] kept, or `None` when the run has none, such as a run from before they
    /// were kept.
    fn read_params(&self, run_id: &str) -> Result<Option<BTreeMap<String, String>>, PortError> {
        let _ = run_id;
        Ok(None)
    }
    /// Keeps the prompt of a stage and what its session gave back, as the JSON Lines that [`crate::events::stage_file`]
    /// builds.
    /// `index` is the stage's place in run order from 0. The runner calls it once, when the session ends. A store that
    /// keeps no output leaves the default. A store reports its own failure; the runner goes on without the output.
    fn write_stage_output(
        &mut self,
        run_id: &str,
        index: usize,
        stage: &str,
        text: &str,
    ) -> Result<(), PortError> {
        let _ = (run_id, index, stage, text);
        Ok(())
    }
    /// [`RunStore::write_stage_output`] for pass `iteration` of a stage in a loop body, from 1. Pass 1 is kept as
    /// `write_stage_output` keeps it, and a later pass beside it. A store that keeps no pass after the first leaves the
    /// default, which keeps none.
    fn write_stage_pass_output(
        &mut self,
        run_id: &str,
        index: usize,
        stage: &str,
        iteration: u32,
        text: &str,
    ) -> Result<(), PortError> {
        if iteration <= 1 {
            self.write_stage_output(run_id, index, stage, text)
        } else {
            Ok(())
        }
    }
    /// Removes the kept stage outputs of every run but the newest `keep` by run id, which is start order to the
    /// minute. Each run's state stays. Only the holder of the workspace lock calls it, so no run it touches is running.
    /// It is best effort: what cannot be removed now is tried again at the next start.
    fn prune_stage_outputs(&mut self, keep: usize) {
        let _ = keep;
    }
    /// Whether a stop was requested for the run. A store that has no way to ask for one gives `false`.
    fn stop_requested(&self, run_id: &str) -> bool {
        let _ = run_id;
        false
    }
}

/// The process that owns a run: its PID and its start time, so that a person can tell it from a later process that the
/// system gave the same PID. The adapters write `started` as a UTC time, `YYYY-MM-DDTHH:MM:SSZ`, and a reader takes it
/// as plain text. Nothing decides from it whether the owner still runs: the workspace lock does that.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Owner {
    pub pid: u32,
    pub started: String,
}

impl Owner {
    pub fn to_json(&self) -> Json {
        let mut object = Json::object();
        object.insert("pid", Json::Number(u64::from(self.pid)));
        object.insert("started", Json::str(&self.started));
        object
    }

    pub fn from_json(value: &Json) -> Option<Owner> {
        let pid = u32::try_from(value.get("pid")?.as_u64()?).ok()?;
        let started = value.get("started")?.as_str()?.to_string();
        Some(Owner { pid, started })
    }
}

/// What the workspace lock holds: who owns the active run, and which run it is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LockRecord {
    pub owner: Owner,
    pub run_id: String,
}

impl LockRecord {
    /// The record of a `flow verify`, which holds the lock but runs no run: its `run_id` is empty and the text has
    /// `"kind": "verify"`.
    pub fn verify(owner: Owner) -> LockRecord {
        LockRecord {
            owner,
            run_id: String::new(),
        }
    }

    /// Whether this is the record of a `flow verify` and not of a run.
    pub fn is_verify(&self) -> bool {
        self.run_id.is_empty()
    }

    /// The text of the lock file. Keys are sorted, and there is no final newline.
    pub fn to_text(&self) -> String {
        let mut object = self.owner.to_json();
        object.insert("run_id", Json::str(&self.run_id));
        if self.is_verify() {
            object.insert("kind", Json::str("verify"));
        }
        object.compact()
    }

    /// The record in a lock file's text, or `None` if the text is not one. The run id must match the run id pattern,
    /// since a message prints it, unless the record is a verify's, which names no run.
    pub fn from_text(text: &str) -> Option<LockRecord> {
        let value = json::parse(text).ok()?;
        let run_id = value.get("run_id")?.as_str()?;
        let verify = value.get("kind").and_then(Json::as_str) == Some("verify");
        if verify != run_id.is_empty() || (!verify && !is_run_id(run_id)) {
            return None;
        }
        Some(LockRecord {
            owner: Owner::from_json(&value)?,
            run_id: run_id.to_string(),
        })
    }
}

/// The answer to an attempt to take the workspace lock.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Claim {
    Acquired,
    /// Another process holds the lock. `Some` is the record it wrote. `None` when the owner is not known: its record
    /// cannot be read, or another start is taking or reading the lock at that moment.
    Held(Option<LockRecord>),
}

/// One active run per workspace, across processes. The lock is held from a claim that gives [`Claim::Acquired`] until
/// [`RunLock::release`], or until the process that holds it ends, however it ends. So while a caller holds it, no
/// other process runs a run in the workspace, and any run whose state still says `running` was abandoned.
pub trait RunLock {
    /// Takes the lock for `record` if no process holds it, and stores `record` for refused starts to read. Two callers
    /// can never both get [`Claim::Acquired`].
    fn try_claim(&mut self, record: &LockRecord) -> Result<Claim, PortError>;
    /// Gives the lock back. Does nothing if this caller does not hold it.
    fn release(&mut self);
}

/// The record of the workflows the user has confirmed. One entry holds the trust hash the user confirmed for one
/// workflow of one repository.
pub trait TrustStore {
    /// The hash confirmed for workflow `workflow` of the repository `repo`, which is its canonical root. A record that
    /// cannot be read or parsed holds nothing, so this gives `None` for every workflow then.
    fn recorded(&self, repo: &str, workflow: &str) -> Option<String>;
    /// Stores `hash` for the workflow. Two writers at once must not lose an update.
    fn record(&mut self, repo: &str, workflow: &str, hash: &str) -> Result<(), PortError>;
    /// Removes the entry. `Ok(false)` if there was none.
    fn revoke(&mut self, repo: &str, workflow: &str) -> Result<bool, PortError>;
    /// Whether a record could be kept at all. It is checked before the user is asked, so that a yes is never
    /// followed by a failure to keep it.
    fn can_record(&self) -> Result<(), PortError> {
        Ok(())
    }
}

/// The person at the keyboard, if there is one.
pub trait Terminal {
    /// Whether a person can be asked. A run with no terminal must not wait for an answer.
    fn is_available(&self) -> bool;
    /// Why nobody can be asked, as a clause that fits after "and": `None` when a person can be asked. The default says
    /// that there is no terminal, which is all that a terminal that only knows yes or no can say.
    fn why_unavailable(&self) -> Option<&'static str> {
        (!self.is_available()).then_some("there is no terminal to ask")
    }
    /// Writes `summary` and then `question` to the person and makes sure both are on screen.
    fn show(&mut self, summary: &str, question: &str);
    /// Drops the input that is waiting, and the input that arrives soon after, so that a key pressed before the
    /// question was on screen cannot answer it. Called after `show` and before `read_answer`. This lowers the risk
    /// and does not remove it: input that is still on its way after the drop has ended can be read as the answer.
    fn discard_pending_input(&mut self);
    /// Drops the input that is waiting and what arrives in the next `window`, and tells whether something that arrived
    /// in the window was dropped. A caller that must look elsewhere between two waits (a stop request) drops in slices.
    /// The default drops as [`Terminal::discard_pending_input`] does and says nothing was lost.
    fn drop_input_within(&mut self, window: Duration) -> bool {
        let _ = window;
        self.discard_pending_input();
        false
    }
    /// Reads one line of the answer, without its line end. `None` when the input has ended or cannot be read.
    fn read_answer(&mut self) -> Option<String>;

    /// Shows `summary` and `question` and gives `true` only when the person answers yes. The input is dropped after the
    /// question is shown, because a question that is not on screen yet cannot be answered, and before the answer is
    /// read, so that nothing typed earlier is. A terminal that does not override this method gets the order from here.
    fn confirm(&mut self, summary: &str, question: &str) -> bool {
        self.show(summary, question);
        self.discard_pending_input();
        self.read_answer().is_some_and(|answer| is_yes(&answer))
    }

    /// Like [`Terminal::read_answer`], but gives up after `limit`, or as soon as `stop` is set. The default has no clock
    /// to wait on, so it is for a terminal that already has its answer. A terminal that can wait overrides it.
    fn read_answer_within(&mut self, limit: Duration, stop: &AtomicBool) -> Reply {
        let _ = (limit, stop);
        match self.read_answer() {
            Some(line) => Reply::Line(line),
            None => Reply::End,
        }
    }

    /// [`Terminal::confirm`] with a limit on the wait: shows, drops the input, and reads for at most `limit`, in that
    /// order. The wait starts after the drop has ended.
    fn confirm_within(
        &mut self,
        summary: &str,
        question: &str,
        limit: Duration,
        stop: &AtomicBool,
    ) -> Reply {
        self.show(summary, question);
        self.discard_pending_input();
        self.read_answer_within(limit, stop)
    }

    /// Tells the person something, on a line of its own. It asks nothing. The default says nothing.
    fn say(&mut self, line: &str) {
        let _ = line;
    }

    /// How many columns the screen has, when it can be read. A line that is wider wraps onto more rows. The default
    /// does not know.
    fn columns(&self) -> Option<usize> {
        None
    }
}

/// What a read of the person's answer gave.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Reply {
    /// One line, without its line end.
    Line(String),
    /// The limit passed with no line.
    TimedOut,
    /// The stop flag was set while waiting.
    Cancelled,
    /// The person typed more than an answer can hold without ending the line. It is not a yes.
    TooLong,
    /// The input has ended, or cannot be read: the terminal was closed.
    End,
}

/// Whether `answer` is a yes: `y` or `yes` in any case, with the space and the line end (`\n` or `\r\n`) around it
/// ignored. Anything else is no, a longer word that starts with `y` included.
pub fn is_yes(answer: &str) -> bool {
    let answer = answer.trim();
    answer.eq_ignore_ascii_case("y") || answer.eq_ignore_ascii_case("yes")
}

/// A harness that runs agent stages. The tools of an agent are defined differently for each one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Runner {
    KiroCli,
    Claude,
}

impl Runner {
    pub fn as_str(self) -> &'static str {
        match self {
            Runner::KiroCli => "kiro-cli",
            Runner::Claude => "claude",
        }
    }
}

/// Where an agent definition was found: the project root is searched first, then the home folder (spec: "Finding the
/// agent").
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Placement {
    Project,
    Home,
}

impl Placement {
    pub fn as_str(self) -> &'static str {
        match self {
            Placement::Project => "project",
            Placement::Home => "home folder",
        }
    }
}

/// The tools an agent definition lets the runner run without asking. The names are as the definition spells them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AgentTools {
    /// Kiro: the tools in the agent's own allow list. Claude: the tools in its `tools` key. Both can be empty.
    Listed(Vec<String>),
    /// A Claude definition with no `tools` key. Every tool is available, and the key pre-approves none, because the
    /// runner then passes no `--allowedTools`.
    EveryToolNonePreApproved,
    /// The definition is there but this build cannot say. The text says why. A Claude `tools` list that has an item
    /// outside `[A-Za-z0-9_*:.-]+` (other than the `Agent(...)` form), such as `Bash(git status)` or a quoted item in a
    /// `[...]` list, is `Unknown` as a whole. An empty list is `Listed` with no item and pre-approves nothing.
    Unknown(String),
}

/// One agent definition that a harness would use.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentDefinition {
    pub runner: Runner,
    pub placement: Placement,
    pub tools: AgentTools,
    /// Other keys of the definition that can change what runs, such as `hooks` and `mcpServers`, by name. This build
    /// does not read their values, so the summary names them and nothing more.
    pub also_sets: Vec<String>,
    /// The file the definition was read from, as the summary shows it: `~/` for a file in the home folder, otherwise
    /// the path below the folder it was found in.
    pub file: String,
    /// Set when the id does not lead to one definition: two files declare it, or the file that declares it has a file
    /// stem that is not the id. `tools` is then `Unknown`, and a run or a trust record for a workflow that names the
    /// agent is refused, because the harness may use a file this build did not describe.
    pub ambiguous: bool,
}

/// Finds agent definitions the way the harness will, from the project root and then from the home folder.
pub trait AgentCatalog {
    /// The definition of `agent` for each runner harness that has one: at most one for each, the nearest. Empty if
    /// none has. The Kiro definition comes first.
    fn definitions(&self, agent: &str) -> Vec<AgentDefinition>;
}

#[cfg(test)]
mod tests {
    use super::*;

    const MARKER: &str = "0123456789abcdef0123456789abcdef";

    #[test]
    fn y_and_yes_in_any_case_confirm() {
        for answer in [
            "y",
            "Y",
            "yes",
            "YES",
            "Yes",
            "yEs\n",
            " yes \r\n",
            "y\r\n",
            "\ty\n",
        ] {
            assert!(is_yes(answer), "{answer:?}");
        }
    }

    #[test]
    fn anything_else_declines() {
        for answer in [
            "",
            "\n",
            "n",
            "N",
            "no",
            "ye",
            "yep",
            "yes please",
            "y\ty",
            "yy",
            "y n",
            "yes.",
            "\u{ff59}",
            "1",
        ] {
            assert!(!is_yes(answer), "{answer:?}");
        }
    }

    /// A terminal that records the order of the calls and answers from a line.
    struct Recording {
        calls: Vec<&'static str>,
        answer: Option<&'static str>,
    }

    impl Terminal for Recording {
        fn is_available(&self) -> bool {
            true
        }
        fn show(&mut self, _summary: &str, _question: &str) {
            self.calls.push("show");
        }
        fn discard_pending_input(&mut self) {
            self.calls.push("discard");
        }
        fn read_answer(&mut self) -> Option<String> {
            self.calls.push("read");
            self.answer.map(str::to_string)
        }
    }

    #[test]
    fn confirm_shows_then_drops_the_input_then_reads_and_only_a_yes_confirms() {
        for (answer, expected) in [
            (Some("y"), true),
            (Some("Yes"), true),
            (Some("n"), false),
            (Some(""), false),
            (Some("yep"), false),
            (None, false),
        ] {
            let mut terminal = Recording {
                calls: Vec::new(),
                answer,
            };
            assert_eq!(
                terminal.confirm("summary", "question? "),
                expected,
                "{answer:?}"
            );
            assert_eq!(terminal.calls, ["show", "discard", "read"]);
        }
    }

    /// The timed question has the order of the plain one: show, drop the input, then read. A terminal with no clock
    /// reads its one line, or reports the end.
    #[test]
    fn confirm_within_shows_then_drops_the_input_then_reads() {
        let stop = AtomicBool::new(false);
        for (answer, expected) in [
            (Some("y"), Reply::Line("y".to_string())),
            (Some(""), Reply::Line(String::new())),
            (None, Reply::End),
        ] {
            let mut terminal = Recording {
                calls: Vec::new(),
                answer,
            };
            let reply =
                terminal.confirm_within("summary", "question? ", Duration::from_secs(1), &stop);
            assert_eq!(reply, expected);
            assert_eq!(terminal.calls, ["show", "discard", "read"]);
        }
    }

    /// A terminal that gives no reason says there is no terminal, and one that can be asked gives none.
    #[test]
    fn the_default_reason_for_a_terminal_that_cannot_be_asked_is_that_there_is_none() {
        struct Closed;
        impl Terminal for Closed {
            fn is_available(&self) -> bool {
                false
            }
            fn show(&mut self, _: &str, _: &str) {}
            fn discard_pending_input(&mut self) {}
            fn read_answer(&mut self) -> Option<String> {
                None
            }
        }
        assert_eq!(
            Closed.why_unavailable(),
            Some("there is no terminal to ask")
        );
        let open = Recording {
            calls: Vec::new(),
            answer: None,
        };
        assert_eq!(open.why_unavailable(), None);
    }

    fn record(text: &str) -> Option<ProcessGroup> {
        ProcessGroup::from_json(&json::parse(text).unwrap())
    }

    #[test]
    fn a_group_record_keeps_its_marker_and_one_without_reads_as_none() {
        let group = ProcessGroup {
            pgid: 42,
            started: "linux:boot:7".to_string(),
            deadline_ms: None,
            marker: Some(MARKER.to_string()),
        };
        let text = group.to_json().compact();
        assert!(text.contains(&format!("\"marker\":\"{MARKER}\"")), "{text}");
        assert_eq!(record(&text), Some(group.clone()));

        // A record made before markers has no such key and reads with none, and so does one written with none.
        let older =
            r#"{"pgid": 42, "started": "linux:boot:7", "deadline": "2026-11-05T12:30:00Z"}"#;
        let read = record(older).unwrap();
        assert_eq!((read.pgid, read.marker), (42, None));
        let unmarked = ProcessGroup {
            marker: None,
            ..group
        };
        assert!(!unmarked.to_json().compact().contains("marker"));

        // A key that this version does not know is ignored, so a state written by a later version still reads here.
        let newer = r#"{"pgid": 42, "started": "x", "marker": "m", "something_new": [1, 2]}"#;
        assert_eq!(record(newer).unwrap().pgid, 42);
        // A marker that is not text reads as none.
        assert_eq!(
            record(r#"{"pgid": 42, "started": "x", "marker": 5}"#)
                .unwrap()
                .marker,
            None
        );
    }

    #[test]
    fn only_32_lower_hex_digits_are_a_marker() {
        assert!(is_marker(MARKER));
        assert!(is_marker(&"f".repeat(32)));
        for bad in [
            "",
            &MARKER[1..],
            &format!("{MARKER}0"),
            &MARKER.to_uppercase(),
            &format!("g{}", &MARKER[1..]),
            &format!(" {}", &MARKER[1..]),
            &format!("\0{}", &MARKER[1..]),
            &format!("{}\n", &MARKER[1..]),
        ] {
            assert!(!is_marker(bad), "{bad:?}");
        }
    }
}
