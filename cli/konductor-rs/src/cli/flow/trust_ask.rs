// SPDX-License-Identifier: Apache-2.0
//
// trust_ask.rs: the trust question that `konductor flow view` puts to the person at its terminal when the page asks
// for a run of a workflow that is not trusted.
//
// The question is not the one of `flow run`. A script in the page, or anyone who holds the session token, can save a
// workflow and press Run, so the person sees the text of the workflow and not only the summary: every stage's prompt in
// full, with its `{run.<param>}` references unfilled, the params with their defaults and the outcome of each stage. A
// yes trusts that text, as `flow trust` does. The goal and the params of a Run are filled in later, are listed apart
// and are not covered by the answer. The question has a time limit that is shorter than the one the page waits for, one
// question is open at a time and no other run starts meanwhile. A question that a person refuses is not asked again for
// the same bytes. One that nobody answered in time is asked again at once for the same bytes, and for other bytes only
// after a pause. Ctrl+C and the end of input get the pause for every question, and the refusals are capped. What is
// shown and what is recorded come from the one read of the workflow file that the server made, so a save while the
// person reads changes nothing about the run.

use std::collections::BTreeSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, TryLockError};
use std::time::{Duration, Instant};

use workflow_adapters::canvas::{QuestionSlot, TrustAnswer};
use workflow_core::ports::{is_yes, Reply, Terminal, TrustStore};
use workflow_core::runner::{unfilled_prompts, Prepared};
use workflow_core::trust::{escape_text, plain};

use super::{trust_question, HASH_PREFIX_LENGTH};

/// How long a person has to answer, counted from the end of the drain of their input. The page gives a start
/// [`PAGE_START_TIMEOUT`], and the rest of that time is for reading the file, the network and the start.
pub(super) const TRUST_ASK_LIMIT: Duration = Duration::from_secs(12);

/// How long the page waits for the answer of a start: `NEXT_REQUEST_TIMEOUT_MS` in
/// `workflow-canvas/src/next-ui/next-http.ts`. The limit above has to stay under it, or the page gives up on a start
/// that the person is still answering and says it does not know whether the run started.
pub(super) const PAGE_START_TIMEOUT: Duration = Duration::from_secs(15);

/// The two drains of the person's input that come with a question that nobody answers: one before the wait starts and
/// one after it ends, each `DRAIN_WINDOW` of `workflow-adapters`' terminal (500 ms; a test keeps the two equal).
const DRAINS: Duration = Duration::from_secs(1);

// The build stops on a limit that, with both drains, leaves the page no whole second for the rest of the start.
const _: () = assert!(TRUST_ASK_LIMIT.as_secs() + DRAINS.as_secs() < PAGE_START_TIMEOUT.as_secs());

/// After a question that nobody answered, no question about other bytes is asked for this long. Without it a script
/// could let a question expire and open another for other bytes, and a `y` that was meant for the first would confirm
/// the second. A question about the same bytes has no such risk and is asked at once, after a timeout.
const COOLDOWN: Duration = Duration::from_secs(10);

/// The declines and the unanswered questions of one session that are put up with. After that nothing is asked.
const MAX_REFUSALS: usize = 3;

/// The most that a question shows: screen rows, and bytes. The summary line and the question come on top of the rows.
const MAX_ROWS: usize = 200;
const MAX_BYTES: usize = 16 * 1024;

/// The width of a screen when the terminal does not say.
const DEFAULT_COLUMNS: usize = 80;

/// Every line of text that the page wrote starts with this, so that none of it can pass for a line of the question.
const QUOTE: &str = "| ";

/// The lead line says what a yes covers.
const COVERAGE: &str =
    "A yes trusts the workflow's text; the goal and params of each Run are not part of it.";

/// The heading above the goal and the params of this Run.
const PER_RUN: &str = "Filled in for each Run. A yes does not cover them:";

/// What the terminal says when the person ended the question with Ctrl+C, and when the server was stopped (the
/// terminate signal or a hangup) while it was open. Neither trusts anything.
const CANCELLED_BY_PERSON: &str = "Question cancelled with Ctrl+C. Nothing was trusted.";
const CANCELLED_BY_STOP: &str =
    "The server stopped while the question was open. Nothing was trusted.";

/// The bytes a question is about: the reference the page runs and the hash of the trust inputs (the workflow text,
/// its prompt files and its agent files), never the hash of the document text alone. Two questions about the same pair
/// show the same bytes. The repository key is left out on purpose: it is fixed for a `ViewEntry`, so it cannot differ
/// inside one session's memory.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub(super) struct BytesId {
    pub reference: String,
    pub trust_hash: String,
}

impl BytesId {
    pub(super) fn new(reference: &str, trust_hash: &str) -> BytesId {
        BytesId {
            reference: reference.to_string(),
            trust_hash: trust_hash.to_string(),
        }
    }
}

/// What the person is asked about.
pub(super) struct TrustOffer {
    pub name: String,
    /// The key of the trust record: the repository.
    pub key: String,
    /// The hash of the bytes that are shown and that will run.
    pub hash: String,
    /// What is shown above the question, or `None` when it is longer than a terminal question may be.
    pub shown: Option<String>,
}

impl TrustOffer {
    /// The bytes this question is about.
    pub(super) fn bytes(&self) -> BytesId {
        BytesId::new(&self.name, &self.hash)
    }
}

/// The person at the terminal, as the server sees them.
pub(super) trait TrustAsker: Send + Sync {
    fn ask(&self, offer: &TrustOffer) -> TrustAnswer;

    /// Whether a question is open now. A run that another call starts meanwhile would write to the terminal that the
    /// person is reading, so the server refuses it. The default has no question.
    fn is_open(&self) -> bool {
        false
    }

    /// Takes the place for a question before the question is built, so that a start in between is refused as pending
    /// (see [`workflow_adapters::canvas::RunEntry::begin_question`]). `None` when a question has the place. The place
    /// is let go when the value is dropped. The default has no place to take.
    fn begin(&self) -> Option<QuestionSlot> {
        Some(Box::new(()))
    }

    /// Whether `ask` would put a question about these bytes to a person now: nobody is asked about it already, there is
    /// a terminal, a yes can be kept, the person did not refuse these bytes, the refusals are under the cap, and the
    /// pause after an unanswered question about other bytes is over. Reads state only: it asks nothing and records
    /// nothing. The default asks no one.
    fn can_ask(&self, bytes: &BytesId) -> bool {
        let _ = bytes;
        false
    }
}

/// The place for a question of [`TerminalAsker`]: while it lives, `is_open` is true.
struct OpenSlot(Arc<AtomicBool>);

impl Drop for OpenSlot {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// Characters that print as blank but are not white space and that `escape_text` leaves alone: fillers of Braille,
/// Hangul and Khmer, and the combining grapheme joiner.
const BLANK_LOOKING: [char; 7] = [
    '\u{2800}', '\u{3164}', '\u{FFA0}', '\u{115F}', '\u{1160}', '\u{17B4}', '\u{034F}',
];

/// Whether a line shows nothing: every character is white space, not graphic, or a filler that prints as blank.
fn is_blank(line: &str) -> bool {
    line.chars()
        .all(|c| c.is_whitespace() || c.is_control() || BLANK_LOOKING.contains(&c))
}

/// The line without the characters at its end that print as nothing (see [`is_blank`]), so that lines which differ only
/// by such a suffix look the same to the fold of identical lines, as they do on the screen.
fn shown_part(line: &str) -> &str {
    line.trim_end_matches(|c: char| {
        c.is_whitespace() || c.is_control() || BLANK_LOOKING.contains(&c)
    })
}

/// `escaped`, which is already safe to print, with `| ` before each line, so that nothing the page wrote can pass for
/// a line that the terminal wrote. Three or more lines in a row that are blank (see [`is_blank`]) become one
/// `| [N blank lines]`, and three or more identical lines become the line once and `| [N same lines]`, so padding
/// cannot push earlier text off the screen.
fn quoted(escaped: &str) -> String {
    let lines: Vec<&str> = escaped.split('\n').collect();
    let mut out: Vec<String> = Vec::with_capacity(lines.len());
    let mut at = 0;
    while at < lines.len() {
        let blank = is_blank(lines[at]);
        let run = lines[at..]
            .iter()
            .take_while(|line| {
                if blank {
                    is_blank(line)
                } else {
                    shown_part(line) == shown_part(lines[at])
                }
            })
            .count();
        if blank {
            if run >= 3 {
                out.push(format!("{QUOTE}[{run} blank lines]"));
            } else {
                out.extend((0..run).map(|_| QUOTE.to_string()));
            }
        } else {
            out.push(format!("{QUOTE}{}", lines[at]));
            if run >= 3 {
                out.push(format!("{QUOTE}[{run} same lines]"));
            } else {
                out.extend((1..run).map(|_| format!("{QUOTE}{}", lines[at])));
            }
        }
        at += run;
    }
    out.join("\n")
}

/// How many rows of a screen `text` takes up, where a line wider than the screen wraps. A character that is not ASCII
/// counts as two columns, which is the most that a terminal gives one, so the count is never too low.
pub(super) fn screen_rows(text: &str, columns: usize) -> usize {
    let columns = columns.max(1);
    text.trim_end_matches('\n')
        .split('\n')
        .map(|line| {
            let width: usize = line.chars().map(|c| if c.is_ascii() { 1 } else { 2 }).sum();
            width.div_ceil(columns).max(1)
        })
        .sum()
}

/// What a start from the page shows the person: a line that says why the question is asked and what a yes covers, the
/// summary, the text of each stage, and the goal and params of this Run on lines of their own. `None` when it is over
/// [`MAX_BYTES`] bytes. The rows are counted by the asker, which knows the width of the screen.
///
/// The text of a stage is its prompt with each `{run.<param>}` reference left as it is, so the person sees what the
/// workflow says, and the answer covers that text. `recorded` is the hash that was trusted before, if one was. Every
/// character that can move the cursor, recolour the screen or reorder the text is shown as an escape, and every line
/// that the page wrote (the summary, the header of each stage, the text of a stage, the goal and the params) starts
/// with `| `.
pub(super) fn page_block(
    name: &str,
    recorded: Option<&str>,
    summary: &str,
    prepared: &Prepared,
) -> Option<String> {
    let shown_name = plain(name);
    let mut text = match recorded {
        None => format!("First use of '{shown_name}'. {COVERAGE}\n\n"),
        Some(old) => {
            let old: String = old.chars().take(HASH_PREFIX_LENGTH).collect();
            format!(
                "'{shown_name}' was trusted at {}, now changed. {COVERAGE}\n\n",
                plain(&old)
            )
        }
    };
    text.push_str(&quoted(&escape_text(summary.trim_end_matches('\n'))));
    text.push_str("\n\nThe text of each stage. A reference such as {run.goal} is left unfilled:\n");
    let unfilled = unfilled_prompts(&prepared.workflow);
    for (position, stage) in prepared.workflow.stages.iter().enumerate() {
        text.push('\n');
        // A `uses` stage names the workflow it runs, as written, and has no text of its own.
        let kind = match (&stage.gate, &stage.uses) {
            (Some(gate), _) => gate.kind.key().to_string(),
            (None, Some(uses)) => format!("uses '{uses}'"),
            (None, None) => format!("agent '{}'", stage.agent),
        };
        text.push_str(&quoted(&escape_text(&format!(
            "--- stage '{}' ({kind}) ---",
            stage.name
        ))));
        text.push('\n');
        if let Some(outcome) = &stage.outcome {
            text.push_str(&quoted(&escape_text(&format!("Outcome: {outcome}"))));
            text.push('\n');
        }
        let prompt = match (&stage.gate, &stage.uses) {
            (Some(gate), _) => gate.instruction.as_str(),
            (None, Some(_)) => "",
            (None, None) => unfilled.get(position).map_or("", String::as_str),
        };
        text.push_str(&quoted(&escape_text(prompt)));
        text.push('\n');
    }
    text.push_str(&format!("\n{PER_RUN}\n"));
    let mut per_run = vec![format!("goal: {}", prepared.goal)];
    for (param, declared) in prepared
        .workflow
        .params
        .iter()
        .filter(|(param, _)| param.as_str() != "goal")
    {
        let value = prepared
            .params
            .get(param)
            .map_or("no value", String::as_str);
        let default = declared
            .default
            .as_ref()
            .map_or("no default".to_string(), |default| {
                format!("default: {default}")
            });
        per_run.push(format!("param {param}: {value} ({default})"));
    }
    for line in per_run {
        text.push_str(&quoted(&escape_text(&line)));
        text.push('\n');
    }
    let text = text.trim_end_matches('\n').to_string();
    (text.len() <= MAX_BYTES).then_some(text)
}

/// The offer for a workflow, with its `shown` made by [`page_block`].
pub(super) fn offer(
    name: &str,
    key: &str,
    hash: &str,
    recorded: Option<&str>,
    summary: &str,
    prepared: &Prepared,
) -> TrustOffer {
    TrustOffer {
        name: name.to_string(),
        key: key.to_string(),
        hash: hash.to_string(),
        shown: page_block(name, recorded, summary, prepared),
    }
}

/// The terminal and the record, which one question at a time may use.
struct Seat {
    terminal: Box<dyn Terminal + Send>,
    store: Box<dyn TrustStore + Send>,
}

/// What the session remembers about the questions it asked.
#[derive(Default)]
struct Memory {
    /// The bytes that the person refused.
    declined: BTreeSet<BytesId>,
    /// The declines and the unanswered questions, together.
    refusals: usize,
    /// No question about other bytes is asked before this moment.
    quiet_until: Option<Instant>,
    /// The bytes of the latest question that timed out. They are asked again at once, because the person had the time to
    /// read them. A question that Ctrl+C, a stop or the end of input ended leaves this empty, so every next question
    /// waits for `quiet_until`. Written in the same call as `quiet_until`.
    unanswered: Option<BytesId>,
}

/// Whether the pause after an unanswered question holds a question about `bytes` back: it is not over, and the
/// question is not about the bytes that timed out. `ask` and `can_ask` both read this, so they agree.
fn in_cooldown(memory: &Memory, bytes: &BytesId, now: Instant) -> bool {
    memory.quiet_until.is_some_and(|until| now < until) && memory.unanswered.as_ref() != Some(bytes)
}

/// Asks at the terminal of the process. The question is the one open seat, taken with `try_lock`, so a second start
/// gets an answer at once and no lock of the server is held while a person reads.
pub(super) struct TerminalAsker {
    seat: Mutex<Seat>,
    memory: Mutex<Memory>,
    /// Set when the server is told to stop: a question that is open ends.
    stop: Arc<AtomicBool>,
    /// Set by the interrupt signal alone (Ctrl+C), before `stop` is. A stop with this set was the person's; a stop
    /// without it is the server being ended by another signal.
    ctrl_c: Arc<AtomicBool>,
    /// Set while a question is open, from the moment the seat is taken to the moment it is let go.
    open: Arc<AtomicBool>,
    now: Arc<dyn Fn() -> Instant + Send + Sync>,
    limit: Duration,
    cooldown: Duration,
    max_refusals: usize,
}

impl TerminalAsker {
    pub(super) fn new(
        terminal: Box<dyn Terminal + Send>,
        store: Box<dyn TrustStore + Send>,
        stop: Arc<AtomicBool>,
    ) -> TerminalAsker {
        TerminalAsker {
            seat: Mutex::new(Seat { terminal, store }),
            memory: Mutex::new(Memory::default()),
            stop,
            ctrl_c: Arc::new(AtomicBool::new(false)),
            open: Arc::new(AtomicBool::new(false)),
            now: Arc::new(Instant::now),
            limit: TRUST_ASK_LIMIT,
            cooldown: COOLDOWN,
            max_refusals: MAX_REFUSALS,
        }
    }

    /// Takes the flag that the interrupt signal sets, so that a question that a Ctrl+C ended says so.
    pub(super) fn with_ctrl_c(mut self, ctrl_c: Arc<AtomicBool>) -> TerminalAsker {
        self.ctrl_c = ctrl_c;
        self
    }

    /// What the session remembers has to be read and written without the seat being let go of in between, so a caller
    /// holds the seat and takes this only for a moment.
    fn remembered<T>(&self, use_memory: impl FnOnce(&mut Memory) -> T) -> Option<T> {
        self.memory
            .lock()
            .ok()
            .map(|mut memory| use_memory(&mut memory))
    }
}

impl TrustAsker for TerminalAsker {
    fn is_open(&self) -> bool {
        self.open.load(Ordering::SeqCst)
    }

    /// The flag is owned by the slot alone: `begin` sets it and the drop of the slot clears it, so `ask` does not touch
    /// it. Where no terminal can be asked, the place is not held, because the question that follows ends at once and a
    /// start in those moments would be refused as pending for nothing.
    fn begin(&self) -> Option<QuestionSlot> {
        // The seat and the terminal are checked before the flag is set, so that a start in between never sees a place
        // that is held for nothing. A seat that is busy or poisoned keeps the place: `ask` answers for it.
        let nobody_to_ask = self
            .seat
            .try_lock()
            .is_ok_and(|seat| !seat.terminal.is_available());
        if nobody_to_ask {
            return Some(Box::new(()));
        }
        self.open
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .ok()?;
        Some(Box::new(OpenSlot(Arc::clone(&self.open))))
    }

    /// A probe that meets a held seat answers false, which only means a missed early dialog. It never waits.
    fn can_ask(&self, bytes: &BytesId) -> bool {
        // A seat that is busy or poisoned has a question open or cannot be used, so nobody can be asked.
        if self.is_open() {
            return false;
        }
        let Ok(seat) = self.seat.try_lock() else {
            return false;
        };
        if !seat.terminal.is_available() || seat.store.can_record().is_err() {
            return false;
        }
        let now = (self.now)();
        self.remembered(|memory| {
            !memory.declined.contains(bytes)
                && memory.refusals < self.max_refusals
                && !in_cooldown(memory, bytes, now)
        })
        .unwrap_or(false)
    }

    fn ask(&self, offer: &TrustOffer) -> TrustAnswer {
        // The place is held by the slot of `begin`. Where `begin` found no terminal it held none, and a terminal that
        // turns up since is not asked: the question would show while `is_open` is false, and a start would not be
        // refused as pending.
        if !self.is_open() {
            return TrustAnswer::Unavailable;
        }
        // One question at a time. A panic in an earlier question poisons the seat, which is no reason to say that a
        // question is open for ever.
        let mut seat = match self.seat.try_lock() {
            Ok(seat) => seat,
            Err(TryLockError::WouldBlock) => return TrustAnswer::Busy,
            Err(TryLockError::Poisoned(_)) => return TrustAnswer::Unavailable,
        };
        let now = (self.now)();
        let bytes = offer.bytes();
        let refused_before = self.remembered(|memory| {
            if memory.declined.contains(&bytes) {
                Some(TrustAnswer::No)
            } else if memory.refusals >= self.max_refusals {
                Some(TrustAnswer::Capped)
            } else if in_cooldown(memory, &bytes, now) {
                Some(TrustAnswer::Cooldown)
            } else {
                None
            }
        });
        match refused_before {
            None => return TrustAnswer::Unavailable,
            Some(Some(answer)) => return answer,
            Some(None) => {}
        }
        let Seat { terminal, store } = &mut *seat;
        // A question where a yes cannot be kept, or where nobody can answer, is not asked.
        if !terminal.is_available() || store.can_record().is_err() {
            return TrustAnswer::Unavailable;
        }
        // From here the terminal is the person's: the caller holds the place (`begin`) until the question is over, so no
        // other run starts meanwhile.
        let name = plain(&offer.name);
        let columns = terminal.columns().unwrap_or(DEFAULT_COLUMNS);
        let fits = offer
            .shown
            .as_deref()
            .filter(|block| screen_rows(block, columns) <= MAX_ROWS);
        let Some(block) = fits else {
            // A question that cannot be shown counts as a refusal, so a script that saves a workflow and presses Run
            // over and over cannot fill the terminal with this line.
            self.remembered(|memory| memory.refusals += 1);
            terminal.say(&format!(
                "Too long to show here. Run konductor flow trust {name}."
            ));
            self.say_if_capped(terminal.as_mut(), &name);
            return TrustAnswer::TooLong;
        };
        let (shown, question) = trust_question(&offer.name, block, &offer.hash, " and run it");
        let reply = terminal.confirm_within(&shown, &question, self.limit, &self.stop);
        let too_long = matches!(reply, Reply::TooLong);
        match reply {
            Reply::Line(line) if is_yes(&line) => {
                if let Err(error) = store.record(&offer.key, &offer.name, &offer.hash) {
                    terminal.say(&format!("The trust record was not kept: {}", error.0));
                    return TrustAnswer::Unavailable;
                }
                terminal.say(&format!("Trusted '{name}'. The run starts on the page."));
                TrustAnswer::Yes
            }
            Reply::Line(_) | Reply::TooLong => {
                self.remembered(|memory| {
                    memory.declined.insert(bytes);
                    memory.refusals += 1;
                });
                if too_long {
                    terminal.say("That answer is too long. Nothing was trusted.");
                } else {
                    terminal.say(&format!(
                        "Not trusted: '{name}'. flow view will not ask about it again until it restarts. To trust it later, run konductor flow trust {name} in this folder."
                    ));
                }
                self.say_if_capped(terminal.as_mut(), &name);
                TrustAnswer::No
            }
            Reply::TimedOut => {
                self.unanswered(terminal.as_mut(), Some(bytes));
                terminal.say(&format!(
                    "No answer in {} seconds. Nothing was trusted. Press Run again on the page to be asked again.",
                    self.limit.as_secs()
                ));
                self.say_if_capped(terminal.as_mut(), &name);
                TrustAnswer::TimedOut
            }
            Reply::Cancelled => {
                self.unanswered(terminal.as_mut(), None);
                terminal.say(if self.ctrl_c.load(Ordering::SeqCst) {
                    CANCELLED_BY_PERSON
                } else {
                    CANCELLED_BY_STOP
                });
                TrustAnswer::Cancelled
            }
            Reply::End => {
                self.unanswered(terminal.as_mut(), None);
                terminal.say("Stopped before an answer. Nothing was trusted.");
                TrustAnswer::Cancelled
            }
        }
    }
}

impl TerminalAsker {
    /// Once, when the refusal that was just counted is the one that reaches the cap: later Runs are refused without a
    /// word in this terminal, so this is where the person learns why no question comes any more.
    fn say_if_capped(&self, terminal: &mut dyn Terminal, name: &str) {
        let reached = self.remembered(|memory| memory.refusals == self.max_refusals);
        if reached == Some(true) {
            terminal.say(&format!(
                "No more trust questions until flow view restarts. Run konductor flow trust {name} in this folder to trust it."
            ));
        }
    }

    /// After a question that nobody answered: what was typed since is thrown away, because it was meant for a question
    /// that is over, and the next questions wait. The wait is counted from the end of the drain, so it is the whole
    /// cooldown whatever the drain took. `timed_out` holds the bytes of a question that ran out of time, which may be
    /// asked again at once; a question that was cancelled or met the end of input passes `None`, and nothing is exempt.
    fn unanswered(&self, terminal: &mut dyn Terminal, timed_out: Option<BytesId>) {
        terminal.discard_pending_input();
        let now = (self.now)();
        let cooldown = self.cooldown;
        self.remembered(|memory| {
            memory.refusals += 1;
            memory.quiet_until = Some(now + cooldown);
            memory.unanswered = timed_out;
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{BTreeMap, VecDeque};
    use std::sync::atomic::AtomicUsize;
    use std::sync::mpsc;
    use workflow_core::ports::PortError;

    const HASH: &str = "8bb804da3f9a01bc8bb804da3f9a01bc8bb804da3f9a01bc8bb804da3f9a01bc";
    const OTHER_HASH: &str = "3f9a01bc8bb804da3f9a01bc8bb804da3f9a01bc8bb804da3f9a01bc8bb804da";

    type Log = Arc<Mutex<Vec<String>>>;

    /// A terminal that records what it was asked to do and answers from a queue.
    struct FakeTerminal {
        available: bool,
        replies: Arc<Mutex<VecDeque<Reply>>>,
        log: Log,
        limits: Arc<Mutex<Vec<Duration>>>,
        panics: bool,
        /// A reply that a question waits for: the test sends it when it wants the question answered.
        wait_for: Option<Mutex<mpsc::Receiver<Reply>>>,
        /// The width the terminal reports, 0 for one that does not know.
        columns: Arc<AtomicUsize>,
    }

    impl Terminal for FakeTerminal {
        fn is_available(&self) -> bool {
            self.available
        }
        fn show(&mut self, summary: &str, question: &str) {
            self.log
                .lock()
                .unwrap()
                .push(format!("show {summary}{question}"));
        }
        fn discard_pending_input(&mut self) {
            self.log.lock().unwrap().push("discard".to_string());
        }
        fn read_answer(&mut self) -> Option<String> {
            None
        }
        fn read_answer_within(&mut self, limit: Duration, stop: &AtomicBool) -> Reply {
            self.log.lock().unwrap().push("read".to_string());
            self.limits.lock().unwrap().push(limit);
            assert!(!self.panics, "the terminal failed");
            if stop.load(Ordering::SeqCst) {
                return Reply::Cancelled;
            }
            if let Some(waiting) = &self.wait_for {
                return waiting
                    .lock()
                    .unwrap()
                    .recv_timeout(Duration::from_secs(20))
                    .unwrap_or(Reply::TimedOut);
            }
            self.replies
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or(Reply::End)
        }
        fn say(&mut self, line: &str) {
            self.log.lock().unwrap().push(format!("say {line}"));
        }
        fn columns(&self) -> Option<usize> {
            Some(self.columns.load(Ordering::SeqCst)).filter(|columns| *columns > 0)
        }
    }

    struct FakeStore {
        kept: Arc<Mutex<BTreeMap<(String, String), String>>>,
        can_record: bool,
        fails: bool,
    }

    impl TrustStore for FakeStore {
        fn recorded(&self, repo: &str, workflow: &str) -> Option<String> {
            self.kept
                .lock()
                .unwrap()
                .get(&(repo.to_string(), workflow.to_string()))
                .cloned()
        }
        fn record(&mut self, repo: &str, workflow: &str, hash: &str) -> Result<(), PortError> {
            if self.fails {
                return Err(PortError("the disk is full".to_string()));
            }
            self.kept
                .lock()
                .unwrap()
                .insert((repo.to_string(), workflow.to_string()), hash.to_string());
            Ok(())
        }
        fn revoke(&mut self, _: &str, _: &str) -> Result<bool, PortError> {
            Ok(false)
        }
        fn can_record(&self) -> Result<(), PortError> {
            if self.can_record {
                Ok(())
            } else {
                Err(PortError("read only".to_string()))
            }
        }
    }

    /// An asker on fakes, and what a test looks at afterwards.
    struct Bench {
        asker: TerminalAsker,
        log: Log,
        replies: Arc<Mutex<VecDeque<Reply>>>,
        limits: Arc<Mutex<Vec<Duration>>>,
        kept: Arc<Mutex<BTreeMap<(String, String), String>>>,
        clock: Arc<Mutex<Instant>>,
        stop: Arc<AtomicBool>,
        ctrl_c: Arc<AtomicBool>,
        columns: Arc<AtomicUsize>,
    }

    impl Bench {
        fn new(replies: Vec<Reply>) -> Bench {
            Bench::with(replies, true, true, false, None)
        }

        fn with(
            replies: Vec<Reply>,
            available: bool,
            can_record: bool,
            panics: bool,
            wait_for: Option<mpsc::Receiver<Reply>>,
        ) -> Bench {
            let log = Log::default();
            let replies = Arc::new(Mutex::new(VecDeque::from(replies)));
            let limits = Arc::new(Mutex::new(Vec::new()));
            let kept = Arc::new(Mutex::new(BTreeMap::new()));
            let stop = Arc::new(AtomicBool::new(false));
            let clock = Arc::new(Mutex::new(Instant::now()));
            let columns = Arc::new(AtomicUsize::new(0));
            let ctrl_c = Arc::new(AtomicBool::new(false));
            let mut asker = TerminalAsker::new(
                Box::new(FakeTerminal {
                    available,
                    replies: Arc::clone(&replies),
                    log: Arc::clone(&log),
                    limits: Arc::clone(&limits),
                    panics,
                    wait_for: wait_for.map(Mutex::new),
                    columns: Arc::clone(&columns),
                }),
                Box::new(FakeStore {
                    kept: Arc::clone(&kept),
                    can_record,
                    fails: false,
                }),
                Arc::clone(&stop),
            )
            .with_ctrl_c(Arc::clone(&ctrl_c));
            let reads = Arc::clone(&clock);
            asker.now = Arc::new(move || *reads.lock().unwrap());
            Bench {
                asker,
                log,
                replies,
                limits,
                kept,
                clock,
                stop,
                ctrl_c,
                columns,
            }
        }

        /// A question as the server asks it: inside the place that `begin` takes. A place that is already held stays
        /// the holder's.
        fn ask(&self, offer: &TrustOffer) -> TrustAnswer {
            let _place = self.asker.begin();
            self.asker.ask(offer)
        }

        fn advance(&self, by: Duration) {
            *self.clock.lock().unwrap() += by;
        }

        fn calls(&self) -> Vec<String> {
            self.log.lock().unwrap().clone()
        }
    }

    fn line(text: &str) -> Reply {
        Reply::Line(text.to_string())
    }

    fn offer_of(name: &str, hash: &str) -> TrustOffer {
        TrustOffer {
            name: name.to_string(),
            key: "/repo".to_string(),
            hash: hash.to_string(),
            shown: Some("Workflow: plan\n".to_string()),
        }
    }

    #[test]
    fn the_limit_is_shorter_than_the_page_timeout() {
        assert!(TRUST_ASK_LIMIT < PAGE_START_TIMEOUT);
        // Room for reading the file, the network and the start.
        assert!(PAGE_START_TIMEOUT - TRUST_ASK_LIMIT >= Duration::from_secs(2));
        assert_eq!(TRUST_ASK_LIMIT, Duration::from_secs(12));
    }

    #[cfg(unix)]
    #[test]
    fn the_two_drains_are_the_ones_of_the_terminal() {
        assert_eq!(DRAINS, 2 * workflow_adapters::terminal::DRAIN_WINDOW);
        // The wait, both drains and a second for the file and the network fit under the page's wait.
        assert!(TRUST_ASK_LIMIT + DRAINS + Duration::from_secs(1) <= PAGE_START_TIMEOUT);
    }

    #[test]
    fn the_question_is_shown_then_the_input_dropped_then_read_with_the_limit() {
        let bench = Bench::new(vec![line("y")]);
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::Yes);
        let calls = bench.calls();
        assert!(calls[0].starts_with("show Workflow: plan"), "{calls:?}");
        assert!(
            calls[0].ends_with("Trust 'plan' (8bb804da) and run it? [y/N] "),
            "{calls:?}"
        );
        assert_eq!(calls[1..3], ["discard", "read"]);
        assert_eq!(*bench.limits.lock().unwrap(), vec![TRUST_ASK_LIMIT]);
    }

    #[test]
    fn a_yes_records_the_hash_of_the_shown_bytes_and_says_so() {
        let bench = Bench::new(vec![line("YES")]);
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::Yes);
        let kept = bench.kept.lock().unwrap();
        assert_eq!(
            kept.get(&("/repo".to_string(), "plan".to_string()))
                .map(String::as_str),
            Some(HASH)
        );
        assert!(bench
            .calls()
            .contains(&"say Trusted 'plan'. The run starts on the page.".to_string()));
    }

    #[test]
    fn anything_but_a_yes_is_a_no_and_records_nothing() {
        for answer in ["n", "", "yep", "yes please"] {
            let bench = Bench::new(vec![line(answer)]);
            assert_eq!(
                bench.ask(&offer_of("plan", HASH)),
                TrustAnswer::No,
                "{answer:?}"
            );
            assert!(bench.kept.lock().unwrap().is_empty());
        }
    }

    #[test]
    fn a_record_that_cannot_be_kept_ends_as_unavailable_not_as_a_yes() {
        let bench = Bench::new(vec![line("y")]);
        {
            let mut seat = bench.asker.seat.lock().unwrap();
            seat.store = Box::new(FakeStore {
                kept: Arc::default(),
                can_record: true,
                fails: true,
            });
        }
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::Unavailable);
    }

    #[test]
    fn no_answer_in_the_limit_is_unanswered_and_the_terminal_is_flushed() {
        let bench = Bench::new(vec![Reply::TimedOut]);
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::TimedOut);
        let calls = bench.calls();
        assert_eq!(
            calls[calls.len() - 3..],
            [
                "read",
                "discard",
                "say No answer in 12 seconds. Nothing was trusted. Press Run again on the page to be asked again."
            ]
        );
        assert!(bench.kept.lock().unwrap().is_empty());
    }

    #[test]
    fn a_no_says_it_is_not_asked_again_and_the_third_refusal_says_why_no_more_come() {
        let bench = Bench::new(vec![line("n"), line("n"), line("n")]);
        let says = |bench: &Bench| -> Vec<String> {
            bench
                .calls()
                .into_iter()
                .filter(|call| call.starts_with("say "))
                .collect()
        };
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::No);
        assert_eq!(
            says(&bench),
            ["say Not trusted: 'plan'. flow view will not ask about it again until it restarts. To trust it later, run konductor flow trust plan in this folder."]
        );
        assert_eq!(bench.ask(&offer_of("plan", OTHER_HASH)), TrustAnswer::No);
        assert_eq!(says(&bench).len(), 2, "no cap line before the cap");
        assert_eq!(bench.ask(&offer_of("plan", "cc")), TrustAnswer::No);
        let said = says(&bench);
        assert_eq!(said.len(), 4);
        assert_eq!(
            said[3],
            "say No more trust questions until flow view restarts. Run konductor flow trust plan in this folder to trust it."
        );
    }

    #[test]
    fn a_stop_ends_the_question_as_cancelled() {
        let bench = Bench::new(vec![line("y")]);
        bench.stop.store(true, Ordering::SeqCst);
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::Cancelled);
        assert!(bench.kept.lock().unwrap().is_empty());
    }

    #[test]
    fn ctrl_c_and_a_server_stop_end_the_question_with_their_own_message() {
        let says = |bench: &Bench| -> Vec<String> {
            bench
                .calls()
                .into_iter()
                .filter(|call| call.starts_with("say "))
                .collect()
        };
        // Ctrl+C sets its own flag and then the stop flag.
        let bench = Bench::new(vec![line("y")]);
        bench.ctrl_c.store(true, Ordering::SeqCst);
        bench.stop.store(true, Ordering::SeqCst);
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::Cancelled);
        assert_eq!(
            says(&bench),
            ["say Question cancelled with Ctrl+C. Nothing was trusted."]
        );
        assert!(bench.kept.lock().unwrap().is_empty());
        // The terminate signal or a hangup sets the stop flag alone.
        let bench = Bench::new(vec![line("y")]);
        bench.stop.store(true, Ordering::SeqCst);
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::Cancelled);
        assert_eq!(
            says(&bench),
            ["say The server stopped while the question was open. Nothing was trusted."]
        );
        assert!(bench.kept.lock().unwrap().is_empty());
        // Neither is a decline of this workflow: the question may be asked again once the cooldown is over.
        bench.advance(COOLDOWN + Duration::from_secs(1));
        bench.stop.store(false, Ordering::SeqCst);
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::Yes);
    }

    #[test]
    fn a_run_right_after_a_timeout_asks_nothing_and_a_late_y_is_never_read() {
        let bench = Bench::new(vec![Reply::TimedOut, line("y")]);
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::TimedOut);
        let before = bench.calls().len();
        // Other bytes, a new Run, and a `y` that is waiting for the first question.
        bench.advance(Duration::from_secs(9));
        assert_eq!(
            bench.ask(&offer_of("plan", OTHER_HASH)),
            TrustAnswer::Cooldown
        );
        assert_eq!(bench.calls().len(), before, "the terminal was not touched");
        assert_eq!(
            bench.replies.lock().unwrap().len(),
            1,
            "the late y is unread"
        );
        bench.advance(Duration::from_secs(2));
        assert_eq!(bench.ask(&offer_of("plan", OTHER_HASH)), TrustAnswer::Yes);
    }

    #[test]
    fn timeouts_and_declines_count_toward_the_cap_of_three() {
        let bench = Bench::new(vec![Reply::TimedOut, line("n"), Reply::TimedOut, line("y")]);
        let hashes = [HASH, OTHER_HASH, "aa", "bb"];
        for (position, hash) in hashes.iter().take(3).enumerate() {
            bench.advance(Duration::from_secs(11));
            let answer = bench.ask(&offer_of("plan", hash));
            assert_ne!(answer, TrustAnswer::Unavailable, "{position}");
        }
        let before = bench.calls().len();
        bench.advance(Duration::from_secs(11));
        assert_eq!(bench.ask(&offer_of("plan", hashes[3])), TrustAnswer::Capped);
        assert_eq!(bench.calls().len(), before, "nothing is asked over the cap");
    }

    #[test]
    fn a_declined_hash_is_not_asked_again_and_a_changed_one_is() {
        let bench = Bench::new(vec![line("n"), line("y")]);
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::No);
        let before = bench.calls().len();
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::No);
        assert_eq!(bench.calls().len(), before, "the second Run asked nothing");
        // The same bytes under another name are another question, and so are other bytes under the same name.
        assert_eq!(bench.ask(&offer_of("plan", OTHER_HASH)), TrustAnswer::Yes);
    }

    #[test]
    fn the_same_hash_under_another_name_is_asked() {
        let bench = Bench::new(vec![line("n"), line("y")]);
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::No);
        assert_eq!(bench.ask(&offer_of("other", HASH)), TrustAnswer::Yes);
    }

    #[test]
    fn after_three_declines_nothing_is_asked() {
        let bench = Bench::new(vec![line("n"), line("n"), line("n"), line("y")]);
        for hash in [HASH, OTHER_HASH, "cc"] {
            assert_eq!(bench.ask(&offer_of("plan", hash)), TrustAnswer::No);
        }
        let before = bench.calls().len();
        assert_eq!(bench.ask(&offer_of("plan", "dd")), TrustAnswer::Capped);
        assert_eq!(bench.calls().len(), before);
    }

    fn id(name: &str, hash: &str) -> BytesId {
        BytesId::new(name, hash)
    }

    #[test]
    fn can_ask_is_true_with_a_terminal_a_record_and_a_quiet_session_and_asks_nothing() {
        let bench = Bench::new(vec![line("y")]);
        assert!(bench.asker.can_ask(&id("plan", HASH)));
        assert!(bench.calls().is_empty(), "the terminal was not touched");
        assert!(bench.kept.lock().unwrap().is_empty());
        assert_eq!(bench.replies.lock().unwrap().len(), 1, "no reply was read");
    }

    #[test]
    fn can_ask_is_false_with_no_terminal_or_no_way_to_keep_a_yes() {
        assert!(!Bench::with(vec![], false, true, false, None)
            .asker
            .can_ask(&id("plan", HASH)));
        assert!(!Bench::with(vec![], true, false, false, None)
            .asker
            .can_ask(&id("plan", HASH)));
    }

    #[test]
    fn can_ask_is_false_during_the_cooldown_and_true_after_it() {
        let bench = Bench::new(vec![Reply::TimedOut]);
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::TimedOut);
        bench.advance(Duration::from_secs(9));
        assert!(!bench.asker.can_ask(&id("plan", OTHER_HASH)));
        bench.advance(Duration::from_secs(2));
        assert!(bench.asker.can_ask(&id("plan", OTHER_HASH)));
    }

    #[test]
    fn can_ask_is_false_for_a_declined_hash_and_over_the_cap() {
        let bench = Bench::new(vec![line("n"), line("n"), line("n")]);
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::No);
        assert!(!bench.asker.can_ask(&id("plan", HASH)), "refused bytes");
        assert!(bench.asker.can_ask(&id("plan", OTHER_HASH)), "other bytes");
        assert!(bench.asker.can_ask(&id("other", HASH)), "another name");
        assert_eq!(bench.ask(&offer_of("plan", OTHER_HASH)), TrustAnswer::No);
        assert_eq!(bench.ask(&offer_of("plan", "cc")), TrustAnswer::No);
        assert!(
            !bench.asker.can_ask(&id("plan", "dd")),
            "over the cap of three"
        );
    }

    #[test]
    fn can_ask_is_false_while_a_question_is_open() {
        let (answer, waiting) = mpsc::channel();
        let bench = Arc::new(Bench::with(vec![], true, true, false, Some(waiting)));
        let first = Arc::clone(&bench);
        let open = std::thread::spawn(move || first.ask(&offer_of("plan", HASH)));
        let until = Instant::now() + Duration::from_secs(10);
        while !bench.calls().contains(&"read".to_string()) {
            assert!(Instant::now() < until, "the question never opened");
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(!bench.asker.can_ask(&id("plan", OTHER_HASH)));
        answer.send(line("n")).unwrap();
        assert_eq!(open.join().unwrap(), TrustAnswer::No);
    }

    /// What `ask` does and `can_ask` said just before it: the two have to agree.
    fn asked_with_probe(bench: &Bench, name: &str, hash: &str) -> (bool, TrustAnswer) {
        let can = bench.asker.can_ask(&id(name, hash));
        let answer = bench.ask(&offer_of(name, hash));
        let would_ask = !matches!(
            answer,
            TrustAnswer::Cooldown
                | TrustAnswer::Capped
                | TrustAnswer::No
                | TrustAnswer::Unavailable
        );
        assert_eq!(can, would_ask, "{name} {hash}: {answer:?}");
        (can, answer)
    }

    #[test]
    fn the_same_bytes_are_asked_again_at_once_after_a_timeout() {
        let bench = Bench::new(vec![Reply::TimedOut, line("y")]);
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::TimedOut);
        let before = bench.calls().len();
        assert!(
            bench.asker.can_ask(&id("plan", HASH)),
            "the same bytes can be asked at once"
        );
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::Yes);
        // The second question shows, drops what was typed before, then reads: a `y` typed in between is gone.
        let second = &bench.calls()[before..];
        assert!(second[0].starts_with("show "), "{second:?}");
        assert_eq!(second[1..3], ["discard", "read"], "{second:?}");
        let kept = bench.kept.lock().unwrap();
        assert_eq!(
            kept.get(&("/repo".to_string(), "plan".to_string()))
                .map(String::as_str),
            Some(HASH)
        );
    }

    #[test]
    fn other_bytes_wait_for_the_pause_whether_the_hash_or_the_name_differs() {
        let bench = Bench::new(vec![Reply::TimedOut, line("y")]);
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::TimedOut);
        let before = bench.calls().len();
        bench.advance(Duration::from_secs(9));
        for (name, hash) in [("plan", OTHER_HASH), ("other", HASH)] {
            assert_eq!(
                bench.ask(&offer_of(name, hash)),
                TrustAnswer::Cooldown,
                "{name} {hash}"
            );
            assert!(!bench.asker.can_ask(&id(name, hash)), "{name} {hash}");
        }
        assert_eq!(bench.calls().len(), before, "the terminal was not touched");
        bench.advance(Duration::from_secs(2));
        assert!(bench.asker.can_ask(&id("plan", OTHER_HASH)));
        assert_eq!(bench.ask(&offer_of("plan", OTHER_HASH)), TrustAnswer::Yes);
    }

    #[test]
    fn the_pause_is_counted_from_the_latest_timeout_and_names_the_latest_bytes() {
        let bench = Bench::new(vec![Reply::TimedOut, Reply::TimedOut]);
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::TimedOut);
        bench.advance(Duration::from_secs(11));
        assert_eq!(
            bench.ask(&offer_of("plan", OTHER_HASH)),
            TrustAnswer::TimedOut
        );
        // The first bytes are other bytes again.
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::Cooldown);
        assert!(!bench.asker.can_ask(&id("plan", HASH)));
        assert!(bench.asker.can_ask(&id("plan", OTHER_HASH)));
    }

    #[test]
    fn a_decline_of_the_same_bytes_does_not_end_the_pause_for_other_bytes() {
        let bench = Bench::new(vec![Reply::TimedOut, line("n")]);
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::TimedOut);
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::No);
        assert_eq!(
            bench.ask(&offer_of("plan", OTHER_HASH)),
            TrustAnswer::Cooldown
        );
        assert!(!bench.asker.can_ask(&id("plan", HASH)), "declined bytes");
    }

    #[test]
    fn three_timeouts_for_the_same_bytes_in_a_row_stop_the_questions() {
        let bench = Bench::new(vec![Reply::TimedOut, Reply::TimedOut, Reply::TimedOut]);
        for _ in 0..3 {
            assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::TimedOut);
        }
        let before = bench.calls().len();
        assert!(!bench.asker.can_ask(&id("plan", HASH)));
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::Capped);
        assert_eq!(bench.calls().len(), before, "nothing is printed");
    }

    #[test]
    fn ctrl_c_gets_no_same_bytes_exemption_and_still_counts() {
        let bench = Bench::new(vec![line("y")]);
        bench.ctrl_c.store(true, Ordering::SeqCst);
        bench.stop.store(true, Ordering::SeqCst);
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::Cancelled);
        bench.stop.store(false, Ordering::SeqCst);
        let before = bench.calls().len();
        assert!(!bench.asker.can_ask(&id("plan", HASH)));
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::Cooldown);
        assert_eq!(bench.calls().len(), before, "the terminal was not touched");
        assert_eq!(bench.asker.memory.lock().unwrap().refusals, 1);
        bench.advance(Duration::from_secs(11));
        assert!(bench.asker.can_ask(&id("plan", HASH)));
    }

    #[test]
    fn the_end_of_input_gets_no_same_bytes_exemption_and_still_counts() {
        // No reply is queued, so the fake answers with the end of input.
        let bench = Bench::new(vec![]);
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::Cancelled);
        let before = bench.calls().len();
        assert!(!bench.asker.can_ask(&id("plan", HASH)));
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::Cooldown);
        assert_eq!(bench.calls().len(), before, "the terminal was not touched");
        assert_eq!(bench.asker.memory.lock().unwrap().refusals, 1);
    }

    #[test]
    fn a_cancelled_question_after_a_timeout_takes_the_exemption_away() {
        let bench = Bench::new(vec![Reply::TimedOut, Reply::End]);
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::TimedOut);
        assert!(bench.asker.can_ask(&id("plan", HASH)));
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::Cancelled);
        assert!(!bench.asker.can_ask(&id("plan", HASH)));
    }

    #[test]
    fn can_ask_and_ask_agree_over_the_states_of_a_session() {
        let bench = Bench::new(vec![Reply::TimedOut, Reply::TimedOut, line("n")]);
        // Fresh: asked, and it times out.
        assert_eq!(
            asked_with_probe(&bench, "plan", HASH),
            (true, TrustAnswer::TimedOut)
        );
        // Other bytes during the pause.
        assert_eq!(
            asked_with_probe(&bench, "plan", OTHER_HASH),
            (false, TrustAnswer::Cooldown)
        );
        // The same bytes at once.
        assert_eq!(
            asked_with_probe(&bench, "plan", HASH),
            (true, TrustAnswer::TimedOut)
        );
        // Other bytes after the pause are asked, and the person says no: the third refusal. (An `n` is an answer
        // of a person, so this one is not read as a refusal without a question.)
        bench.advance(Duration::from_secs(11));
        assert!(bench.asker.can_ask(&id("plan", OTHER_HASH)));
        assert_eq!(bench.ask(&offer_of("plan", OTHER_HASH)), TrustAnswer::No);
        // Declined bytes, then anything over the cap.
        assert_eq!(
            asked_with_probe(&bench, "plan", OTHER_HASH),
            (false, TrustAnswer::No)
        );
        assert_eq!(
            asked_with_probe(&bench, "plan", HASH),
            (false, TrustAnswer::Capped)
        );
    }

    #[test]
    fn the_cooldown_is_the_ten_seconds_that_the_page_is_told_to_wait() {
        // The 409 text of `POST /api/run` for a start in the pause says "Wait 10 seconds", in the adapters crate.
        assert_eq!(COOLDOWN, Duration::from_secs(10));
    }

    #[test]
    fn the_cap_is_the_count_that_the_page_is_told() {
        // The 409 text of `POST /api/run` for a start after the cap says how many questions went unanswered or were
        // refused, in words, in the adapters crate. The count is `MAX_REFUSALS`, so the words must follow it.
        let words = ["zero", "one", "two", "three", "four", "five"];
        let word = words
            .get(MAX_REFUSALS)
            .expect("a word for the cap: add it to the list in this test");
        assert!(
            workflow_adapters::canvas::CAPPED_MESSAGE.contains(&format!("after {word} questions")),
            "{}",
            workflow_adapters::canvas::CAPPED_MESSAGE
        );
    }

    #[test]
    fn a_second_run_during_a_question_gets_busy_at_once() {
        let (answer, waiting) = mpsc::channel();
        let bench = Arc::new(Bench::with(vec![], true, true, false, Some(waiting)));
        let first = Arc::clone(&bench);
        let open = std::thread::spawn(move || first.ask(&offer_of("plan", HASH)));
        // The question is open once the terminal has been asked to read.
        let until = Instant::now() + Duration::from_secs(10);
        while !bench.calls().contains(&"read".to_string()) {
            assert!(Instant::now() < until, "the question never opened");
            std::thread::sleep(Duration::from_millis(5));
        }
        let started = Instant::now();
        assert_eq!(bench.ask(&offer_of("plan", OTHER_HASH)), TrustAnswer::Busy);
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "Busy came at once"
        );
        answer.send(line("n")).unwrap();
        assert_eq!(open.join().unwrap(), TrustAnswer::No);
    }

    #[test]
    fn a_poisoned_seat_is_unavailable_not_busy() {
        let bench = Arc::new(Bench::with(vec![], true, true, true, None));
        let failing = Arc::clone(&bench);
        let outcome = std::thread::spawn(move || failing.ask(&offer_of("plan", HASH))).join();
        assert!(
            outcome.is_err(),
            "the terminal panicked inside the question"
        );
        assert_eq!(
            bench.ask(&offer_of("plan", OTHER_HASH)),
            TrustAnswer::Unavailable
        );
    }

    #[test]
    fn nothing_is_shown_where_nobody_can_answer_or_a_yes_cannot_be_kept() {
        for (available, can_record) in [(false, true), (true, false)] {
            let bench = Bench::with(vec![line("y")], available, can_record, false, None);
            assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::Unavailable);
            assert!(bench.calls().is_empty(), "{:?}", bench.calls());
        }
    }

    #[test]
    fn a_question_that_is_too_long_asks_nothing_and_names_the_command() {
        let bench = Bench::new(vec![line("y")]);
        let mut offer = offer_of("plan", HASH);
        offer.shown = None;
        assert_eq!(bench.ask(&offer), TrustAnswer::TooLong);
        assert_eq!(
            bench.calls(),
            vec!["say Too long to show here. Run konductor flow trust plan.".to_string()]
        );
    }

    #[test]
    fn a_16_kib_line_is_over_the_cap_of_rows_and_a_wider_screen_takes_fewer_rows() {
        let bench = Bench::new(vec![line("y")]);
        let mut offer = offer_of("plan", HASH);
        // 16384 columns of text on a screen of 80 are 205 rows, so nothing is asked.
        offer.shown = Some("a".repeat(MAX_BYTES));
        assert_eq!(bench.ask(&offer), TrustAnswer::TooLong);
        assert!(!bench.calls().iter().any(|call| call.starts_with("show")));
        // The same text on a screen that is 200 columns wide is 83 rows, and is asked.
        bench.columns.store(200, Ordering::SeqCst);
        bench.advance(Duration::from_secs(11));
        assert_eq!(bench.ask(&offer), TrustAnswer::Yes);
    }

    #[test]
    fn rows_are_counted_with_the_width_of_the_screen() {
        assert_eq!(screen_rows("", 80), 1);
        assert_eq!(screen_rows(&"a".repeat(80), 80), 1);
        assert_eq!(screen_rows(&"a".repeat(81), 80), 2);
        assert_eq!(screen_rows(&format!("{}\nb\n", "a".repeat(161)), 80), 4);
        // A wide character takes two columns.
        assert_eq!(screen_rows(&"\u{3042}".repeat(41), 80), 2);
    }

    #[test]
    fn a_question_that_cannot_be_shown_counts_toward_the_cap_of_refusals() {
        let bench = Bench::new(vec![]);
        let mut offer = offer_of("plan", HASH);
        offer.shown = None;
        for _ in 0..3 {
            assert_eq!(bench.ask(&offer), TrustAnswer::TooLong);
        }
        let before = bench.calls().len();
        assert_eq!(bench.ask(&offer), TrustAnswer::Capped);
        assert_eq!(bench.calls().len(), before, "nothing more is printed");
    }

    #[test]
    fn an_answer_that_is_too_long_is_a_decline_and_says_so() {
        let bench = Bench::new(vec![Reply::TooLong, line("y")]);
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::No);
        assert!(bench
            .calls()
            .contains(&"say That answer is too long. Nothing was trusted.".to_string()));
        assert!(bench.kept.lock().unwrap().is_empty());
        // It counts as a decline: the same bytes are not asked about again.
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::No);
    }

    #[test]
    fn the_cooldown_starts_after_the_drain() {
        let bench = Bench::new(vec![Reply::TimedOut]);
        // Each drain of the fake takes a second of the clock: one before the wait and one after it.
        let clock = Arc::clone(&bench.clock);
        let asker = bench.asker;
        let log = Arc::clone(&bench.log);
        let ticking = Arc::clone(&clock);
        asker.seat.lock().unwrap().terminal = Box::new(DrainTakesTime {
            clock: ticking,
            log,
        });
        let started = *clock.lock().unwrap();
        let _place = asker.begin();
        assert_eq!(asker.ask(&offer_of("plan", HASH)), TrustAnswer::TimedOut);
        let until = asker.memory.lock().unwrap().quiet_until.unwrap();
        assert_eq!(until, started + Duration::from_secs(2) + COOLDOWN);
    }

    /// A terminal whose drain takes one second, and whose wait times out.
    struct DrainTakesTime {
        clock: Arc<Mutex<Instant>>,
        log: Log,
    }

    impl Terminal for DrainTakesTime {
        fn is_available(&self) -> bool {
            true
        }
        fn show(&mut self, _: &str, _: &str) {}
        fn discard_pending_input(&mut self) {
            *self.clock.lock().unwrap() += Duration::from_secs(1);
            self.log.lock().unwrap().push("discard".to_string());
        }
        fn read_answer(&mut self) -> Option<String> {
            None
        }
        fn read_answer_within(&mut self, _: Duration, _: &AtomicBool) -> Reply {
            Reply::TimedOut
        }
    }

    /// A terminal whose question is open while the test looks.
    struct Looking {
        seen_open: Arc<AtomicBool>,
        probe: Arc<Mutex<Option<Arc<TerminalAsker>>>>,
    }

    impl Terminal for Looking {
        fn is_available(&self) -> bool {
            true
        }
        fn show(&mut self, _: &str, _: &str) {}
        fn discard_pending_input(&mut self) {}
        fn read_answer(&mut self) -> Option<String> {
            None
        }
        fn read_answer_within(&mut self, _: Duration, _: &AtomicBool) -> Reply {
            let asker = self.probe.lock().unwrap().clone().unwrap();
            self.seen_open.store(asker.is_open(), Ordering::SeqCst);
            Reply::Line("n".to_string())
        }
    }

    #[test]
    fn a_question_is_open_from_its_start_to_its_end_and_not_after() {
        let seen_open = Arc::new(AtomicBool::new(false));
        let probe: Arc<Mutex<Option<Arc<TerminalAsker>>>> = Arc::default();
        let asker = Arc::new(TerminalAsker::new(
            Box::new(Looking {
                seen_open: Arc::clone(&seen_open),
                probe: Arc::clone(&probe),
            }),
            Box::new(FakeStore {
                kept: Arc::default(),
                can_record: true,
                fails: false,
            }),
            Arc::new(AtomicBool::new(false)),
        ));
        *probe.lock().unwrap() = Some(Arc::clone(&asker));
        assert!(!asker.is_open());
        let slot = asker.begin().expect("the place was free");
        assert_eq!(asker.ask(&offer_of("plan", HASH)), TrustAnswer::No);
        assert!(seen_open.load(Ordering::SeqCst), "open while it was read");
        drop(slot);
        assert!(!asker.is_open(), "closed once the place was let go");
    }

    // --- what is shown -------------------------------------------------------------------------------------------

    const TWO_STAGES: &str = concat!(
        "format: konductor/1\n",
        "name: plan\n",
        "version: 0.1.0\n",
        "intent:\n",
        "  outcome: Make a plan\n",
        "params:\n",
        "  topic:\n",
        "    default: apples\n",
        "stages:\n",
        "  - name: write\n",
        "    agent: k-developer\n",
        "    outcome: A draft plan\n",
        "    prompt: Write about {run.topic} for {run.goal}. FIRST-PROMPT-TEXT\n",
        "  - name: review\n",
        "    agent: k-quality-assurance\n",
        "    prompt_file: review.md\n",
    );

    fn prepared_with(files: &[(&str, &str)], text: &str) -> Prepared {
        let top = std::env::temp_dir().join(format!(
            "konductor-trust-ask-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(top.join(".konductor/workflows")).unwrap();
        for (path, contents) in files {
            std::fs::write(top.join(".konductor/workflows").join(path), contents).unwrap();
        }
        let source = workflow_adapters::FileSource::under(&top);
        let checked = workflow_core::check_text("plan", text, &source, None);
        assert!(checked.is_valid(), "{:?}", checked.errors());
        let prepared = workflow_core::runner::prepare(
            checked.workflow.clone().unwrap(),
            Some("Say hello"),
            &BTreeMap::new(),
        )
        .unwrap();
        let _ = std::fs::remove_dir_all(&top);
        prepared
    }

    #[test]
    fn the_question_for_a_library_run_names_and_records_its_library_name() {
        let prepared = prepared_with(&[("review.md", "Check the plan.")], TWO_STAGES);
        let hash = "ab12cd34".repeat(8);
        let offer = offer(
            "library/k-plan",
            "/repo",
            &hash,
            None,
            "Workflow: library/k-plan\n",
            &prepared,
        );
        assert_eq!(offer.name, "library/k-plan");
        let shown = offer.shown.unwrap();
        assert!(
            shown.starts_with("First use of 'library/k-plan'."),
            "{shown}"
        );
    }

    #[test]
    fn the_question_for_a_page_run_shows_every_prompt_in_full() {
        let prepared = prepared_with(
            &[("review.md", "SECOND-PROMPT-FROM-A-FILE. Check the plan.")],
            TWO_STAGES,
        );
        let block = page_block("plan", None, "Workflow: plan\n", &prepared).unwrap();
        for needle in [
            "FIRST-PROMPT-TEXT",
            "| Write about {run.topic}",
            "SECOND-PROMPT-FROM-A-FILE. Check the plan.",
            "param topic: apples (default: apples)",
            "| Outcome: A draft plan",
            "| --- stage 'write' (agent 'k-developer') ---",
            "| --- stage 'review' (agent 'k-quality-assurance') ---",
            "| Workflow: plan",
        ] {
            assert!(
                block.contains(needle),
                "{needle:?} is missing from\n{block}"
            );
        }
    }

    #[test]
    fn a_gate_is_shown_with_its_kind_and_its_instruction_and_no_runner_prompt() {
        let text = TWO_STAGES.replace(
            "    agent: k-quality-assurance\n    prompt_file: review.md\n",
            "    human_review: Read <the> plan.\n",
        );
        let prepared = prepared_with(&[], &text);
        let block = page_block("plan", None, "Workflow: plan\n", &prepared).unwrap();
        assert!(
            block.contains("| --- stage 'review' (human_review) ---"),
            "{block}"
        );
        assert!(block.contains("| Read <the> plan."), "{block}");
        assert!(!block.contains("agent ''"), "{block}");
        assert!(!block.contains("Do the part of this work"), "{block}");
    }

    #[cfg(feature = "preview-slice-7")]
    #[test]
    fn a_uses_stage_is_shown_with_its_target_and_no_runner_prompt() {
        let text = TWO_STAGES.replace(
            "    agent: k-quality-assurance\n    prompt_file: review.md\n",
            "    uses: library/review-code\n",
        );
        let prepared = prepared_with(&[], &text);
        let block = page_block("plan", None, "Workflow: plan\n", &prepared).unwrap();
        assert!(
            block.contains("| --- stage 'review' (uses 'library/review-code') ---"),
            "{block}"
        );
        assert!(!block.contains("agent ''"), "{block}");
        assert!(!block.contains("Do the part of this work"), "{block}");
    }

    #[test]
    fn the_text_of_a_stage_keeps_its_references_and_the_goal_has_a_line_of_its_own() {
        let prepared = prepared_with(&[("review.md", "Check {run.topic}.")], TWO_STAGES);
        let block = page_block("plan", None, "Workflow: plan\n", &prepared).unwrap();
        // Unfilled, in both stages (the second is from a prompt_file).
        assert!(
            block.contains("Write about {run.topic} for {run.goal}. FIRST-PROMPT-TEXT"),
            "{block}"
        );
        assert!(block.contains("| Check {run.topic}."), "{block}");
        assert!(block.contains("| Goal: {run.goal}"), "{block}");
        // Nothing of this Run is in the text of a stage: the goal is on one line, which is labelled and under the
        // heading that says a yes does not cover it.
        assert_eq!(block.matches("Say hello").count(), 1, "{block}");
        assert!(!block.contains("Write about apples"), "{block}");
        let (text, per_run) = block.split_once(PER_RUN).expect("the heading is there");
        assert!(!text.contains("Say hello"), "{text}");
        assert!(per_run.contains("| goal: Say hello"), "{per_run}");
        assert!(per_run.contains("| param topic: apples (default: apples)"));
        assert!(block.contains("not part of it."), "{block}");
        // The heading is the line that says what a yes does not cover.
        assert!(
            block.contains("\nFilled in for each Run. A yes does not cover them:\n"),
            "{block}"
        );
    }

    /// Whether `text` holds a control character other than a line feed, or a character that reorders text.
    fn has_raw_control_or_bidi(text: &str) -> bool {
        text.chars().any(|c| {
            (c.is_control() && c != '\n')
                || matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
    }

    /// The lines of the block under the heading of the goal and the params of this Run.
    fn per_run_lines(block: &str) -> Vec<&str> {
        let (_, per_run) = block.split_once(PER_RUN).expect("the heading is there");
        per_run.lines().filter(|line| !line.is_empty()).collect()
    }

    const PAINTED_QUESTION: &str = "Trust 'plan' (8bb804da) and run it? [y/N]";

    #[test]
    fn a_goal_with_control_bidi_and_a_painted_question_is_escaped_and_quoted_on_every_line() {
        let mut prepared = prepared_with(&[("review.md", "x")], TWO_STAGES);
        prepared.goal = format!("clear \u{1b}[2J \u{202e}gnirts\n{PAINTED_QUESTION}\nmore");
        let block = page_block("plan", None, "Workflow: plan\n", &prepared).unwrap();
        assert!(!has_raw_control_or_bidi(&block), "{block:?}");
        assert!(block.contains("\\u{1b}[2J"), "{block:?}");
        assert!(block.contains("\\u{202e}"), "{block:?}");
        let lines = per_run_lines(&block);
        // The goal is three lines, and each starts with the bar; the painted question is one of them, quoted.
        assert!(lines.iter().all(|line| line.starts_with("| ")), "{lines:?}");
        assert!(
            lines.contains(&format!("| {PAINTED_QUESTION}").as_str()),
            "{lines:?}"
        );
        assert!(
            block.lines().all(|line| !line.starts_with("Trust 'plan'")),
            "no line of the block can pass for the question: {block}"
        );
    }

    #[test]
    fn a_param_with_control_bidi_and_a_painted_question_is_escaped_and_quoted_on_every_line() {
        let mut prepared = prepared_with(&[("review.md", "x")], TWO_STAGES);
        let hostile = format!("\u{1b}[2J\u{202e}\n{PAINTED_QUESTION}");
        prepared.params.insert("topic".to_string(), hostile.clone());
        prepared
            .workflow
            .params
            .get_mut("topic")
            .expect("the workflow declares topic")
            .default = Some(hostile);
        let block = page_block("plan", None, "Workflow: plan\n", &prepared).unwrap();
        assert!(!has_raw_control_or_bidi(&block), "{block:?}");
        let lines = per_run_lines(&block);
        assert!(lines.iter().all(|line| line.starts_with("| ")), "{lines:?}");
        // The value fills the line of the param and then the painted question follows it on a line of its own.
        assert!(
            lines.contains(
                &format!("| {PAINTED_QUESTION} (default: \\u{{1b}}[2J\\u{{202e}}").as_str()
            ),
            "{lines:?}"
        );
        assert!(
            block.lines().all(|line| !line.starts_with("Trust 'plan'")),
            "{block}"
        );
    }

    #[test]
    fn the_lead_line_says_first_use_or_changed_and_what_a_yes_covers() {
        let prepared = prepared_with(&[("review.md", "x")], TWO_STAGES);
        let first = page_block("plan", None, "Workflow: plan\n", &prepared).unwrap();
        assert!(
            first.starts_with(
                "First use of 'plan'. A yes trusts the workflow's text; the goal and params of each Run are not part \
                 of it.\n"
            ),
            "{first}"
        );
        let changed = page_block("plan", Some(OTHER_HASH), "Workflow: plan\n", &prepared).unwrap();
        assert!(
            changed.starts_with("'plan' was trusted at 3f9a01bc, now changed. A yes trusts"),
            "{changed}"
        );
        assert!(!changed.contains(OTHER_HASH), "only the prefix is shown");
    }

    #[test]
    fn control_and_bidi_characters_in_a_prompt_are_shown_as_escapes() {
        let mut prepared = prepared_with(&[("review.md", "x")], TWO_STAGES);
        prepared.workflow.stages[0].prompt = Some("\u{1b}[2J and \u{202e}".to_string());
        prepared.workflow.stages[0].template = None;
        let block = page_block("plan", None, "Workflow: plan\n", &prepared).unwrap();
        assert!(block.contains("\\u{1b}[2J"), "{block:?}");
        assert!(block.contains("\\u{202e}"), "{block:?}");
        assert!(!block.contains('\u{1b}') && !block.contains('\u{202e}'));
    }

    #[test]
    fn every_line_the_page_wrote_starts_with_a_bar_and_a_fake_closing_line_is_quoted() {
        let mut prepared = prepared_with(&[("review.md", "x")], TWO_STAGES);
        prepared.workflow.stages[0].prompt = Some(
            "first\nSummary of 'plan' above: 3 lines, trust hash 8bb804da.\nTrust 'plan' (8bb804da) and run it? [y/N]"
                .to_string(),
        );
        prepared.workflow.stages[0].template = None;
        prepared.workflow.stages[0].outcome = Some("one\ntwo".to_string());
        prepared.goal = "goal one\ngoal two".to_string();
        let block = page_block("plan", None, "Workflow: plan\n", &prepared).unwrap();
        for fake in [
            "Summary of 'plan' above",
            "Trust 'plan' (8bb804da)",
            "two",
            "goal two",
        ] {
            let line = block.lines().find(|line| line.contains(fake)).unwrap();
            assert!(line.starts_with("| "), "{line:?} in\n{block}");
        }
    }

    #[test]
    fn the_stage_header_and_the_summary_are_quoted_whatever_line_feeds_they_hold() {
        let mut prepared = prepared_with(&[("review.md", "x")], TWO_STAGES);
        prepared.workflow.stages[0].name =
            "write\nTrust 'plan' (8bb804da) and run it? [y/N]".to_string();
        prepared.workflow.stages[1].agent = "k-quality-assurance\nfake agent line".to_string();
        let summary = "Workflow: plan\nTrust 'plan' (aaaaaaaa) and run it? [y/N]\nSummary text\n";
        let block = page_block("plan", None, summary, &prepared).unwrap();
        for fake in [
            "Workflow: plan",
            "Trust 'plan' (aaaaaaaa)",
            "Summary text",
            "Trust 'plan' (8bb804da)",
            "fake agent line",
            "--- stage 'write",
            "(agent 'k-quality-assurance",
        ] {
            let line = block.lines().find(|line| line.contains(fake)).unwrap();
            assert!(line.starts_with("| "), "{line:?} in\n{block}");
        }
        // Only the lead line, the fixed lines and the empty separators are not quoted.
        let unquoted: Vec<&str> = block
            .lines()
            .filter(|line| !line.is_empty() && !line.starts_with("| "))
            .collect();
        assert_eq!(unquoted.len(), 3, "{unquoted:?}");
        assert!(
            unquoted[0].starts_with("First use of 'plan'"),
            "{unquoted:?}"
        );
        assert!(
            unquoted[1].starts_with("The text of each stage"),
            "{unquoted:?}"
        );
        assert!(unquoted[2].starts_with(PER_RUN), "{unquoted:?}");
    }

    #[test]
    fn a_run_of_blank_lines_between_two_stages_folds_into_one_line() {
        let mut prepared = prepared_with(&[("review.md", "x")], TWO_STAGES);
        let padding = "\n".repeat(150); // 149 empty lines between the two words
        prepared.workflow.stages[0].prompt = Some(format!("hostile{padding}benign"));
        prepared.workflow.stages[0].template = None;
        // White space only counts as blank.
        prepared.workflow.stages[1].prompt = Some("a\n \n\u{3000}\n   \nb\n\nc".to_string());
        prepared.workflow.stages[1].template = None;
        let block = page_block("plan", None, "Workflow: plan\n", &prepared).unwrap();
        assert!(block.contains("| [149 blank lines]"), "{block}");
        assert!(block.contains("| [3 blank lines]"), "{block}");
        // Two blank lines are not folded.
        assert!(block.contains("| b\n|\n| c") || block.contains("| b\n| \n| c"));
        assert!(screen_rows(&block, 80) < 100, "the padding is gone");
    }

    #[test]
    fn lines_that_print_as_blank_but_are_not_white_space_fold_like_blank_ones() {
        let mut prepared = prepared_with(&[("review.md", "x")], TWO_STAGES);
        // U+2800 is a Braille blank: not white space, not a control character, so `escape_text` leaves it.
        let padding = vec!["\u{2800}"; 150].join("\n");
        prepared.workflow.stages[0].prompt = Some(format!("hostile\n{padding}\nbenign"));
        prepared.workflow.stages[0].template = None;
        // A mix of kinds of blank is one run.
        prepared.workflow.stages[1].prompt = Some("a\n\u{2800}\n \n\u{2800}\nb".to_string());
        prepared.workflow.stages[1].template = None;
        let block = page_block("plan", None, "Workflow: plan\n", &prepared).unwrap();
        assert!(
            block.contains("| hostile\n| [150 blank lines]\n| benign"),
            "{block:?}"
        );
        assert!(block.contains("| a\n| [3 blank lines]\n| b"), "{block:?}");
        assert!(screen_rows(&block, 80) < 100, "the padding is gone");
    }

    #[test]
    fn three_or_more_identical_lines_fold_and_two_do_not() {
        let mut prepared = prepared_with(&[("review.md", "x")], TWO_STAGES);
        let repeated = vec!["same"; 150].join("\n");
        prepared.workflow.stages[0].prompt = Some(format!("first\n{repeated}\nlast"));
        prepared.workflow.stages[0].template = None;
        prepared.workflow.stages[1].prompt = Some("p\ntwice\ntwice\nq".to_string());
        prepared.workflow.stages[1].template = None;
        let block = page_block("plan", None, "Workflow: plan\n", &prepared).unwrap();
        // The line is shown once, so the person still reads it, and the count follows.
        assert!(
            block.contains("| first\n| same\n| [150 same lines]\n| last"),
            "{block:?}"
        );
        assert!(block.contains("| p\n| twice\n| twice\n| q"), "{block:?}");
        assert!(screen_rows(&block, 80) < 100, "the repeats are gone");
    }

    #[test]
    fn the_place_for_a_question_is_taken_once_and_let_go_on_every_way_out() {
        let bench = Bench::new(vec![line("n"), Reply::TimedOut]);
        assert!(!bench.asker.is_open());
        let slot = bench.asker.begin().expect("the place was free");
        assert!(bench.asker.is_open(), "taken before anything is asked");
        assert!(bench.asker.begin().is_none(), "one place only");
        // The question runs inside the place and ends.
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::No);
        drop(slot);
        assert!(!bench.asker.is_open());
        // A question that is refused before it is shown (a declined hash) lets go as well.
        let slot = bench.asker.begin().expect("free again");
        assert_eq!(bench.ask(&offer_of("plan", HASH)), TrustAnswer::No);
        drop(slot);
        assert!(!bench.asker.is_open());
    }

    /// Where `begin` found no terminal it held no place, so a terminal that turns up before `ask` is not asked: the
    /// question would show while `is_open` is false and a start would not be refused as pending.
    #[test]
    fn a_question_asked_without_the_place_taken_is_not_shown() {
        let bench = Bench::new(vec![line("y")]);
        assert_eq!(
            bench.asker.ask(&offer_of("plan", HASH)),
            TrustAnswer::Unavailable
        );
        assert!(!bench.asker.is_open(), "the slot owns the flag, not ask");
        assert!(bench.calls().is_empty(), "nothing was shown or read");
        assert!(bench.kept.lock().unwrap().is_empty(), "nothing was trusted");
    }

    #[test]
    fn no_place_is_held_where_there_is_no_terminal_to_ask() {
        let bench = Bench::with(vec![], false, true, false, None);
        let slot = bench.asker.begin();
        assert!(slot.is_some(), "the start goes on to be refused for trust");
        assert!(!bench.asker.is_open(), "nothing is pending");
        drop(slot);
    }

    /// A terminal that is not there, and that notes whether the place was already held when it was asked.
    struct AbsentLooking {
        held_when_asked: Arc<AtomicBool>,
        probe: Arc<Mutex<Option<Arc<TerminalAsker>>>>,
    }

    impl Terminal for AbsentLooking {
        fn is_available(&self) -> bool {
            let asker = self.probe.lock().unwrap().clone().unwrap();
            self.held_when_asked
                .store(asker.is_open(), Ordering::SeqCst);
            false
        }
        fn show(&mut self, _: &str, _: &str) {}
        fn discard_pending_input(&mut self) {}
        fn read_answer(&mut self) -> Option<String> {
            None
        }
        fn read_answer_within(&mut self, _: Duration, _: &AtomicBool) -> Reply {
            Reply::End
        }
    }

    /// The place is not taken and let go again where there is no terminal: it is never held, so a start that comes
    /// in while `begin` looks is refused for trust and not as pending.
    #[test]
    fn the_place_is_not_held_even_for_a_moment_where_there_is_no_terminal() {
        let held_when_asked = Arc::new(AtomicBool::new(true));
        let probe: Arc<Mutex<Option<Arc<TerminalAsker>>>> = Arc::default();
        let asker = Arc::new(TerminalAsker::new(
            Box::new(AbsentLooking {
                held_when_asked: Arc::clone(&held_when_asked),
                probe: Arc::clone(&probe),
            }),
            Box::new(FakeStore {
                kept: Arc::default(),
                can_record: true,
                fails: false,
            }),
            Arc::new(AtomicBool::new(false)),
        ));
        *probe.lock().unwrap() = Some(Arc::clone(&asker));
        let slot = asker.begin();
        assert!(slot.is_some(), "the start goes on to be refused for trust");
        assert!(
            !held_when_asked.load(Ordering::SeqCst),
            "the place was held while the terminal was looked at"
        );
        assert!(!asker.is_open());
        drop(slot);
    }

    #[test]
    fn identical_lines_that_differ_by_a_blank_suffix_fold_together() {
        let mut prepared = prepared_with(&[("review.md", "x")], TWO_STAGES);
        prepared.workflow.stages[0].prompt =
            Some("first\nsame\nsame \nsame\u{2800}\nsame\nlast".to_string());
        prepared.workflow.stages[0].template = None;
        let block = page_block("plan", None, "Workflow: plan\n", &prepared).unwrap();
        assert!(
            block.contains("| first\n| same\n| [4 same lines]\n| last"),
            "{block:?}"
        );
    }

    #[test]
    fn a_page_question_over_200_rows_or_16_kib_asks_nothing() {
        let prepared = prepared_with(&[("review.md", "x")], TWO_STAGES);
        let fixed = page_block("plan", None, "", &prepared).unwrap();
        let rows = screen_rows(&fixed, 80);
        // Rows, not lines: the summary is what makes the block long here.
        // Lines that differ, because three identical lines in a row are folded into one.
        let summary = |count: usize| {
            (0..count)
                .map(|n| format!("line {n}\n"))
                .collect::<String>()
        };
        let block = page_block("plan", None, &summary(MAX_ROWS - rows), &prepared).unwrap();
        assert!(
            screen_rows(&block, 80) <= MAX_ROWS,
            "{}",
            screen_rows(&block, 80)
        );
        let block = page_block("plan", None, &summary(MAX_ROWS - rows + 2), &prepared).unwrap();
        assert!(screen_rows(&block, 80) > MAX_ROWS);
        // Bytes: the block is cut off at 16 KiB.
        let bytes = fixed.len();
        let one_line = |size: usize| "a".repeat(size);
        assert!(page_block("plan", None, &one_line(MAX_BYTES - bytes), &prepared).is_some());
        assert!(page_block("plan", None, &one_line(MAX_BYTES - bytes + 1), &prepared).is_none());
    }
}
