// SPDX-License-Identifier: Apache-2.0
//! The terminal: stdin and stderr. The summary and the question go to stderr, so a run that prints JSON on stdout keeps
//! that stream clean.
//!
//! The answer is read from file descriptor 0 with a buffer that lives only for the call. `std::io::stdin()` is never
//! used for it, because its buffer belongs to the process and survives a flush of the terminal queue: it could hold
//! the second line of `n` and `y` typed ahead, and give that `y` to the next question.

use std::io::{IsTerminal, Write};
#[cfg(unix)]
use std::os::fd::AsFd;
use std::sync::atomic::AtomicBool;
#[cfg(unix)]
use std::sync::atomic::Ordering;
use std::time::Duration;
#[cfg(unix)]
use std::time::Instant;

use workflow_core::ports::{Reply, Terminal};

/// How long the input is drained after the question is shown. It covers input that is still on its way when the
/// question appears: a round trip over ssh, a terminal multiplexer, a paced paste.
#[cfg(unix)]
pub const DRAIN_WINDOW: Duration = Duration::from_millis(500);

/// The most bytes of an answer that are read. A longer answer is cut, and is not a yes.
#[cfg(unix)]
const MAX_ANSWER: usize = 4096;

pub struct StdTerminal;

impl Terminal for StdTerminal {
    /// A person can be asked when the input and the stream the question goes to are the same terminal, the terminal
    /// is in line mode, and this process is its foreground process group. A raw terminal returns every queued key
    /// at once, so no line is a line. A process in the background cannot clear the queue or read from it. A question
    /// that is shown on one terminal and read from another could be answered by a person who never saw it.
    fn is_available(&self) -> bool {
        self.why_unavailable().is_none()
    }

    fn why_unavailable(&self) -> Option<&'static str> {
        if !std::io::stdin().is_terminal() || !std::io::stderr().is_terminal() {
            return Some(NO_TERMINAL);
        }
        terminal_problem()
    }

    fn show(&mut self, summary: &str, question: &str) {
        let mut err = std::io::stderr();
        let _ = write!(err, "{summary}\n{question}");
        let _ = err.flush();
    }

    fn drop_input_within(&mut self, window: Duration) -> bool {
        drop_stdin_within(window)
    }

    fn discard_pending_input(&mut self) {
        if discard_stdin() {
            // The person typed while the input was being dropped, and sees the echo of what was thrown away. Say
            // that the input is open now, so that the command does not look hung.
            let mut err = std::io::stderr();
            let _ = write!(err, "\n{INPUT_DROPPED_NOTE}");
            let _ = err.flush();
        }
    }

    fn read_answer(&mut self) -> Option<String> {
        read_stdin_line()
    }

    fn read_answer_within(&mut self, limit: Duration, stop: &AtomicBool) -> Reply {
        read_stdin_within(limit, stop)
    }

    fn say(&mut self, line: &str) {
        let mut err = std::io::stderr();
        let _ = writeln!(err, "{line}");
        let _ = err.flush();
    }

    fn columns(&self) -> Option<usize> {
        stderr_columns()
    }
}

/// The width of the terminal that the question is written to (`TIOCGWINSZ` on standard error). `None` when it cannot
/// be read or reads as zero.
#[cfg(unix)]
fn stderr_columns() -> Option<usize> {
    rustix::termios::tcgetwinsize(rustix::stdio::stderr())
        .ok()
        .map(|size| usize::from(size.ws_col))
        .filter(|columns| *columns > 0)
}

#[cfg(not(unix))]
fn stderr_columns() -> Option<usize> {
    None
}

/// The reasons that a terminal is not asked, as the command says them: "..., and {reason}, so ...".
const NO_TERMINAL: &str = "there is no terminal to ask";
#[cfg(unix)]
const NOT_LINE_MODE: &str = "the terminal is not in line mode";
#[cfg(unix)]
const NOT_FOREGROUND: &str = "this command is not in the foreground of its terminal";
#[cfg(unix)]
const TWO_TERMINALS: &str = "the input and the output are not the same terminal";

/// Shown on the terminal after the drop, when something that was typed during it was thrown away.
const INPUT_DROPPED_NOTE: &str = "What you typed a moment ago was ignored. Answer now: ";

/// The line shown after input was dropped, for a caller that drops it in looks.
pub(crate) fn input_dropped_note() -> &'static str {
    INPUT_DROPPED_NOTE
}

/// Why the terminal of this process cannot be asked, once input and output are both terminals. A terminal that cannot
/// be inspected counts as one that cannot be asked.
#[cfg(unix)]
fn terminal_problem() -> Option<&'static str> {
    use rustix::termios::{tcgetattr, tcgetpgrp, LocalModes};

    let stdin = rustix::stdio::stdin();
    if !same_terminal(stdin, rustix::stdio::stderr()) {
        return Some(TWO_TERMINALS);
    }
    if !tcgetattr(stdin).is_ok_and(|modes| modes.local_modes.contains(LocalModes::ICANON)) {
        return Some(NOT_LINE_MODE);
    }
    if !tcgetpgrp(stdin).is_ok_and(|group| group == rustix::process::getpgrp()) {
        return Some(NOT_FOREGROUND);
    }
    None
}

/// Whether two descriptors are the same terminal device. Two descriptors that cannot be inspected are not.
#[cfg(unix)]
fn same_terminal<A: AsFd, B: AsFd>(a: A, b: B) -> bool {
    match (rustix::fs::fstat(a), rustix::fs::fstat(b)) {
        (Ok(a), Ok(b)) => a.st_rdev == b.st_rdev,
        _ => false,
    }
}

/// Drops the waiting input and what arrives in the window. `true` when something that arrived in the window was
/// dropped.
#[cfg(unix)]
fn discard_stdin() -> bool {
    clear_carry();
    discard_input(rustix::stdio::stdin(), DRAIN_WINDOW)
}

/// Drops the waiting input and what arrives in `window`, and the part of a line that was kept. `true` when something
/// was dropped, including what was waiting before the call.
#[cfg(unix)]
fn drop_stdin_within(window: Duration) -> bool {
    clear_carry();
    drop_within(rustix::stdio::stdin(), window)
}

/// [`drop_stdin_within`] on `fd`.
#[cfg(unix)]
fn drop_within<Fd: AsFd + Copy>(fd: Fd, window: Duration) -> bool {
    // shortcut: an unfinished line that is still being typed is flushed with no note, as the flush of the trust
    // question does it. Only a finished line or a Ctrl-D chunk is seen. Upgrade when a terminal API reports the line
    // buffer.
    // The reads come before any flush. A count and then a flush would drop, with no note, a line that the terminal
    // hands over between the two, which a pty does a moment after the line is written.
    let dropped = drain_input(fd, window);
    flush_input(fd);
    dropped
}

#[cfg(unix)]
fn read_stdin_line() -> Option<String> {
    read_line(rustix::stdio::stdin())
}

/// The most bytes of a line that a terminal in line mode keeps: 4095 on Linux and 1023 on macOS.
#[cfg(unix)]
const TERMINAL_LINE_LIMIT: usize = if cfg!(target_os = "macos") {
    1023
} else {
    4095
};

// The part of a line that an earlier look read and that has no line end: a Ctrl-D in the middle of a line hands the
// typed part over, and the rest comes later. The next look goes on with it, so a question asked in short looks loses
// nothing. It is cleared when the line ends and when the input is dropped.
#[cfg(unix)]
thread_local! {
    static CARRY: std::cell::RefCell<Vec<u8>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// Forgets the part of a line that was kept, for input that is dropped.
#[cfg(unix)]
fn clear_carry() {
    CARRY.with(|carry| carry.borrow_mut().clear());
}

#[cfg(unix)]
fn read_stdin_within(limit: Duration, stop: &AtomicBool) -> Reply {
    let mut line = CARRY.with(|carry| std::mem::take(&mut *carry.borrow_mut()));
    let reply = match read_line_within_from(rustix::stdio::stdin(), limit, stop, &mut line) {
        // A terminal in line mode keeps this many bytes of a line and drops the rest without saying so, so a line that
        // long may have been cut, and what is left is not the answer that was typed.
        Reply::Line(text) if text.len() >= TERMINAL_LINE_LIMIT => Reply::TooLong,
        reply => reply,
    };
    if matches!(reply, Reply::TimedOut | Reply::Cancelled) {
        CARRY.with(|carry| *carry.borrow_mut() = line);
    }
    reply
}

/// One line from `fd` within `limit`, looking at the stop flag while it waits. Every read is preceded by a wait with
/// the time that is left, so a line that arrives in pieces (a `y`, a Ctrl-D that hands it over, and an Enter later)
/// ends as TimedOut or Cancelled when the limit or the stop comes first, and never as a late Line.
#[cfg(all(unix, test))]
fn read_line_within<Fd: AsFd + Copy>(fd: Fd, limit: Duration, stop: &AtomicBool) -> Reply {
    read_line_within_from(fd, limit, stop, &mut Vec::new())
}

/// [`read_line_within`] that goes on with the bytes already in `line`, and leaves in it what it read when the limit or
/// the stop came first.
#[cfg(unix)]
fn read_line_within_from<Fd: AsFd + Copy>(
    fd: Fd,
    limit: Duration,
    stop: &AtomicBool,
    line: &mut Vec<u8>,
) -> Reply {
    let deadline = Instant::now() + limit;
    let mut buffer = [0u8; MAX_ANSWER];
    // A line that an earlier look cut at the size of an answer is still being dropped: it stays full, with no line end,
    // until its tail reaches the Enter or the input ends, however many looks that takes.
    if line.len() >= MAX_ANSWER && !line.contains(&b'\n') {
        return drop_to_the_line_end_within(fd, deadline, stop, &mut buffer);
    }
    loop {
        match wait_for_input(fd, deadline.saturating_duration_since(Instant::now()), stop) {
            Waited::Ready => {}
            Waited::TimedOut => return Reply::TimedOut,
            Waited::Cancelled => return Reply::Cancelled,
            Waited::Closed => return Reply::End,
        }
        match read_chunk(fd, line, &mut buffer) {
            Chunk::More => {}
            Chunk::Over => {
                // A line cut at the size of an answer is declined whatever follows. Its tail is dropped with the same
                // waits as the answer, so a person who does not finish the line neither holds the question past the
                // limit nor hides the stop: the limit ends it as TimedOut and the stop as Cancelled, and only a tail
                // that reaches its Enter or the end of the input is TooLong.
                if line.len() >= MAX_ANSWER && !line.contains(&b'\n') {
                    return drop_to_the_line_end_within(fd, deadline, stop, &mut buffer);
                }
                return match finish_line(fd, line, &mut buffer) {
                    Read::Line(line) => Reply::Line(line),
                    Read::TooLong => Reply::TooLong,
                    Read::Closed => Reply::End,
                };
            }
            Chunk::Failed => return Reply::End,
        }
    }
}

/// Without a way to flush the input there is no way to ask, so a terminal is never available and these are never
/// reached.
#[cfg(not(unix))]
fn terminal_problem() -> Option<&'static str> {
    Some(NO_TERMINAL)
}

#[cfg(not(unix))]
fn drop_stdin_within(_: Duration) -> bool {
    false
}

#[cfg(not(unix))]
fn discard_stdin() -> bool {
    false
}

#[cfg(not(unix))]
fn read_stdin_line() -> Option<String> {
    None
}

#[cfg(not(unix))]
fn read_stdin_within(limit: Duration, stop: &AtomicBool) -> Reply {
    let _ = (limit, stop);
    Reply::End
}

/// The flush and the drain, in the order that leaves the least behind: what waits now, what arrives within `window`,
/// and what the last of it left in the queue. `true` when the drain dropped something that arrived in the window.
#[cfg(unix)]
fn discard_input<Fd: AsFd + Copy>(fd: Fd, window: Duration) -> bool {
    flush_input(fd);
    let dropped = drain_input(fd, window);
    flush_input(fd);
    dropped
}

/// Drops the bytes that were typed and not yet read.
#[cfg(unix)]
fn flush_input<Fd: AsFd>(fd: Fd) {
    // A terminal that cannot be flushed is not a reason to stop: the drain that follows still reads what it can.
    let _ = rustix::termios::tcflush(fd, rustix::termios::QueueSelector::IFlush);
}

/// Reads and drops what arrives on `fd` until `window` has passed. The wait is a poll, so a silent terminal costs
/// nothing but the time. `true` when it read and dropped at least one byte.
#[cfg(unix)]
fn drain_input<Fd: AsFd + Copy>(fd: Fd, window: Duration) -> bool {
    use rustix::event::{poll, PollFd, PollFlags, Timespec};

    let deadline = Instant::now() + window;
    let mut sink = [0u8; MAX_ANSWER];
    let mut dropped = false;
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return dropped;
        }
        let Ok(timeout) = Timespec::try_from(left) else {
            std::thread::sleep(left);
            return dropped;
        };
        let mut fds = [PollFd::new(&fd, PollFlags::IN)];
        let polled = poll(&mut fds, Some(&timeout));
        match step(polled, fds[0].revents()) {
            Step::Done => return dropped,
            Step::Again => {}
            // Whatever is read here is dropped. An end of input reads as zero bytes and leaves the loop to the clock.
            Step::Read => {
                dropped |= rustix::io::read(fd, &mut sink).is_ok_and(|count| count > 0);
            }
            Step::SleepOut => {
                std::thread::sleep(left);
                return dropped;
            }
        }
    }
}

/// How often a wait for an answer looks at the stop flag.
#[cfg(unix)]
const STOP_CHECK: Duration = Duration::from_millis(200);

/// How a wait for input ended.
#[cfg(unix)]
#[derive(Debug, PartialEq, Eq)]
enum Waited {
    /// A line is waiting to be read.
    Ready,
    TimedOut,
    Cancelled,
    /// The input is closed, or cannot be polled.
    Closed,
}

/// Waits up to the limit for the descriptor to have input, looking at the stop flag every STOP_CHECK. A terminal in
/// line mode is readable only when a whole line is waiting, so a read after Ready does not hold the caller past the
/// limit.
#[cfg(unix)]
fn wait_for_input<Fd: AsFd + Copy>(fd: Fd, limit: Duration, stop: &AtomicBool) -> Waited {
    use rustix::event::{poll, PollFd, PollFlags, Timespec};

    let deadline = Instant::now() + limit;
    loop {
        if stop.load(Ordering::SeqCst) {
            return Waited::Cancelled;
        }
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Waited::TimedOut;
        }
        let Ok(timeout) = Timespec::try_from(left.min(STOP_CHECK)) else {
            return Waited::Closed;
        };
        let mut fds = [PollFd::new(&fd, PollFlags::IN)];
        let polled = poll(&mut fds, Some(&timeout));
        let events = fds[0].revents();
        match polled {
            Ok(0) | Err(rustix::io::Errno::INTR) => {}
            Err(_) => return Waited::Closed,
            Ok(_) if events.contains(PollFlags::IN) => return Waited::Ready,
            Ok(_) => return Waited::Closed,
        }
    }
}

/// What the drain does after one poll.
#[cfg(unix)]
#[derive(Debug, PartialEq, Eq)]
enum Step {
    /// The window is over, or the terminal is closed and would be readable for ever.
    Done,
    /// Look again.
    Again,
    /// Read and drop what is there.
    Read,
    /// The poll cannot tell when input arrives, so the rest of the window is waited out without it.
    SleepOut,
}

#[cfg(unix)]
fn step(polled: Result<usize, rustix::io::Errno>, events: rustix::event::PollFlags) -> Step {
    use rustix::event::PollFlags;

    match polled {
        // The window ran out.
        Ok(0) => Step::Done,
        Err(rustix::io::Errno::INTR) => Step::Again,
        // A poll that fails, or that does not know the descriptor, would otherwise shorten the delay that the drain
        // exists to give, so the window is waited out.
        Err(_) => Step::SleepOut,
        Ok(_) if events.contains(PollFlags::IN) => Step::Read,
        Ok(_) if events.contains(PollFlags::NVAL) => Step::SleepOut,
        // A terminal that was closed is readable for ever, so waiting out the window would only spin.
        Ok(_) if events.intersects(PollFlags::HUP | PollFlags::ERR) => Step::Done,
        Ok(_) => Step::Again,
    }
}

/// One line from `fd`, without its line end, and at most [`MAX_ANSWER`] bytes of it. The bytes after the first line
/// end are dropped with the buffer. Of a line that is longer, the rest up to its end is read and dropped too, so that
/// it is not left in the queue for whatever reads next. `None` at the end of the input, on a read error, and when
/// there is no line end in the first [`MAX_ANSWER`] bytes: a line that ends with the input, or one that is cut at the
/// size of an answer, is never an answer, whatever it trims to.
#[cfg(unix)]
fn read_line<Fd: AsFd + Copy>(fd: Fd) -> Option<String> {
    match read_line_kind(fd) {
        Read::Line(line) => Some(line),
        Read::TooLong | Read::Closed => None,
    }
}

/// What [`read_line_kind`] found.
#[cfg(unix)]
enum Read {
    Line(String),
    /// [`MAX_ANSWER`] bytes with no line end. The rest of the line was dropped.
    TooLong,
    /// The input ended, or cannot be read, before a line end.
    Closed,
}

/// What one [`read_chunk`] did.
#[cfg(unix)]
enum Chunk {
    /// The line has no end yet and there is room for more.
    More,
    /// The line has its end, is as long as an answer can be, or the input ended.
    Over,
    /// The input cannot be read.
    Failed,
}

/// One read from `fd`, added to `line`.
#[cfg(unix)]
fn read_chunk<Fd: AsFd>(fd: Fd, line: &mut Vec<u8>, buffer: &mut [u8; MAX_ANSWER]) -> Chunk {
    let wanted = MAX_ANSWER - line.len();
    match rustix::io::read(fd, &mut buffer[..wanted]) {
        Ok(0) => Chunk::Over,
        Ok(count) => {
            line.extend_from_slice(&buffer[..count]);
            if line.contains(&b'\n') || line.len() >= MAX_ANSWER {
                Chunk::Over
            } else {
                Chunk::More
            }
        }
        Err(rustix::io::Errno::INTR) => Chunk::More,
        Err(_) => Chunk::Failed,
    }
}

/// [`read_line`], with the answer that is too long told apart from the input that ended. It reads until the line has
/// its end, with no limit of time: its caller is `flow trust`, where the person has as long as they need.
#[cfg(unix)]
fn read_line_kind<Fd: AsFd + Copy>(fd: Fd) -> Read {
    let mut line: Vec<u8> = Vec::new();
    let mut buffer = [0u8; MAX_ANSWER];
    loop {
        match read_chunk(fd, &mut line, &mut buffer) {
            Chunk::More => {}
            Chunk::Over => return finish_line(fd, &line, &mut buffer),
            Chunk::Failed => return Read::Closed,
        }
    }
}

/// What the bytes read so far are, once reading is over.
#[cfg(unix)]
fn finish_line<Fd: AsFd + Copy>(fd: Fd, line: &[u8], buffer: &mut [u8]) -> Read {
    if !line.contains(&b'\n') {
        // No line end in the first MAX_ANSWER bytes is never an answer. A `y` that the input ends on is not a yes, and
        // neither is a `y` padded with spaces to the size of an answer, because `is_yes` trims. On a terminal, a Ctrl-D
        // after `y` hands the `y` over without a line end and the input has not ended: `read_line_within` waits again
        // within the time that is left, and `read_line_kind` reads on until an Enter completes the line. The tail of a
        // cut line is still read and dropped, so the shell does not get it.
        if line.len() >= MAX_ANSWER {
            drop_to_the_line_end(fd, buffer);
            return Read::TooLong;
        }
        return Read::Closed;
    }
    let end = line
        .iter()
        .position(|byte| *byte == b'\n')
        .unwrap_or(line.len());
    // Bytes that are not text are not an answer: a replacement character would put other text in the file than was typed.
    match String::from_utf8(line[..end].to_vec()) {
        Ok(text) => Read::Line(text),
        Err(_) => Read::TooLong,
    }
}

/// Reads and drops bytes up to and including the next line end, or to the end of the input. What is left of a line
/// that was longer than an answer goes here, so the shell does not get it.
#[cfg(unix)]
fn drop_to_the_line_end<Fd: AsFd + Copy>(fd: Fd, buffer: &mut [u8]) {
    loop {
        match rustix::io::read(fd, &mut *buffer) {
            Ok(0) => return,
            Ok(count) => {
                if buffer[..count].contains(&b'\n') {
                    return;
                }
            }
            Err(rustix::io::Errno::INTR) => {}
            Err(_) => return,
        }
    }
}

/// [`drop_to_the_line_end`] for a question with a limit: every read is preceded by a wait with the time left up to
/// `deadline` and the stop flag. The reply is TooLong when the tail reaches its Enter or the input ends, TimedOut when
/// the limit comes first and Cancelled when the stop does; then what is left of the line stays in the queue for the
/// discard that follows an unanswered question.
#[cfg(unix)]
fn drop_to_the_line_end_within<Fd: AsFd + Copy>(
    fd: Fd,
    deadline: Instant,
    stop: &AtomicBool,
    buffer: &mut [u8],
) -> Reply {
    loop {
        match wait_for_input(fd, deadline.saturating_duration_since(Instant::now()), stop) {
            Waited::Ready => {}
            Waited::TimedOut => return Reply::TimedOut,
            Waited::Cancelled => return Reply::Cancelled,
            Waited::Closed => return Reply::TooLong,
        }
        match rustix::io::read(fd, &mut *buffer) {
            Ok(0) => return Reply::TooLong,
            Ok(count) => {
                if buffer[..count].contains(&b'\n') {
                    return Reply::TooLong;
                }
            }
            Err(rustix::io::Errno::INTR) => {}
            Err(_) => return Reply::TooLong,
        }
    }
}

#[cfg(test)]
mod tests {
    /// Off unix there is no flush, so the terminal is never available and no answer is read.
    #[cfg(not(unix))]
    #[test]
    fn read_answer_is_none_and_unreached_off_unix() {
        use workflow_core::ports::Terminal;

        let mut terminal = super::StdTerminal;
        assert!(!terminal.is_available());
        assert_eq!(terminal.read_answer(), None);
    }

    #[cfg(unix)]
    mod unix {
        use std::io::Write;
        use std::time::Duration;

        use super::super::{
            drain_input, flush_input, read_line, read_line_kind, step, Read, Step, MAX_ANSWER,
        };
        use rustix::event::PollFlags;
        use rustix::io::Errno;
        use workflow_core::ports::is_yes;

        /// A long line is cut, and what is left of it goes with it: the next read gets the next line, not the tail.
        #[test]
        fn the_rest_of_a_long_line_is_dropped_with_it() {
            let (reader, mut writer) = std::io::pipe().expect("pipe");
            writer.write_all(&[b'y'; MAX_ANSWER + 44]).expect("write");
            writer.write_all(b"\n").expect("write");
            // The cut line is no answer, and its tail is gone.
            assert_eq!(read_line(&reader), None);
            // A pipe has no lines, so the next line is written after the first was read. On a terminal the tail of
            // the long line is a line of its own, and the next read would return it.
            writer.write_all(b"q\n").expect("write");
            assert_eq!(read_line(&reader).as_deref(), Some("q"));
        }

        /// A line that comes in pieces across short looks is not cut: what an earlier look read goes on into the next.
        #[test]
        fn a_line_in_pieces_across_two_looks_is_one_line() {
            let (reader, mut writer) = std::io::pipe().expect("pipe");
            let stop = std::sync::atomic::AtomicBool::new(false);
            let mut line = Vec::new();
            writer.write_all(b"appr").expect("write");
            let first = super::super::read_line_within_from(
                &reader,
                Duration::from_millis(60),
                &stop,
                &mut line,
            );
            assert_eq!(first, workflow_core::ports::Reply::TimedOut);
            assert_eq!(line, b"appr");
            writer.write_all(b"ove\n").expect("write");
            let second = super::super::read_line_within_from(
                &reader,
                Duration::from_millis(60),
                &stop,
                &mut line,
            );
            assert_eq!(
                second,
                workflow_core::ports::Reply::Line("approve".to_string())
            );
        }

        /// The tail of a line that was cut for its length is dropped across looks: what comes after the cut is never an
        /// answer, even when the look that cut it ended first.
        #[test]
        fn the_tail_of_a_cut_line_is_dropped_across_looks() {
            let (reader, mut writer) = std::io::pipe().expect("pipe");
            let stop = std::sync::atomic::AtomicBool::new(false);
            let mut line = Vec::new();
            writer.write_all(&[b'a'; MAX_ANSWER]).expect("write");
            let first = super::super::read_line_within_from(
                &reader,
                Duration::from_millis(60),
                &stop,
                &mut line,
            );
            assert_eq!(first, workflow_core::ports::Reply::TimedOut);
            writer.write_all(b"approve\n").expect("write");
            let second = super::super::read_line_within_from(
                &reader,
                Duration::from_millis(60),
                &stop,
                &mut line,
            );
            assert_eq!(second, workflow_core::ports::Reply::TooLong);
        }

        /// What an earlier look kept of a line does not answer a question that is asked later: dropping the input drops it.
        #[test]
        fn dropping_the_input_drops_the_kept_part_of_a_line() {
            super::super::CARRY.with(|carry| *carry.borrow_mut() = b"y".to_vec());
            super::super::clear_carry();
            assert!(super::super::CARRY.with(|carry| carry.borrow().is_empty()));
        }

        /// Bytes that are not text are not an answer, and are not changed into other text.
        #[test]
        fn a_line_that_is_not_utf8_is_refused() {
            let (reader, mut writer) = std::io::pipe().expect("pipe");
            writer.write_all(b"caf\xe9\n").expect("write");
            assert!(matches!(read_line_kind(&reader), Read::TooLong));
        }

        #[test]
        fn the_drain_says_whether_it_dropped_something() {
            let (reader, mut writer) = std::io::pipe().expect("pipe");
            assert!(!drain_input(&reader, Duration::from_millis(50)));
            writer.write_all(b"y").expect("write");
            assert!(drain_input(&reader, Duration::from_millis(50)));
        }

        /// A poll that fails, or that does not know the descriptor, waits out the window and does not skip it.
        #[test]
        fn a_poll_that_fails_or_does_not_know_the_descriptor_waits_out_the_window() {
            assert_eq!(step(Err(Errno::BADF), PollFlags::empty()), Step::SleepOut);
            assert_eq!(step(Err(Errno::INVAL), PollFlags::empty()), Step::SleepOut);
            assert_eq!(step(Ok(1), PollFlags::NVAL), Step::SleepOut);
        }

        #[test]
        fn a_poll_says_what_the_drain_does_next() {
            assert_eq!(step(Ok(0), PollFlags::empty()), Step::Done);
            assert_eq!(step(Err(Errno::INTR), PollFlags::empty()), Step::Again);
            assert_eq!(step(Ok(1), PollFlags::IN), Step::Read);
            // Input that arrives together with a hang-up is still read.
            assert_eq!(step(Ok(1), PollFlags::IN | PollFlags::HUP), Step::Read);
            assert_eq!(step(Ok(1), PollFlags::HUP), Step::Done);
            assert_eq!(step(Ok(1), PollFlags::ERR), Step::Done);
        }

        #[test]
        fn the_end_of_the_input_is_none() {
            let (reader, writer) = std::io::pipe().expect("pipe");
            drop(writer);
            assert_eq!(read_line(&reader), None);
        }

        /// A `y` and then the end of the input, with no line end (Ctrl-D on a line that has text), is not an answer.
        #[test]
        fn a_partial_line_at_the_end_of_the_input_is_none_and_does_not_confirm() {
            let (reader, mut writer) = std::io::pipe().expect("pipe");
            writer.write_all(b"y").expect("write");
            drop(writer);
            let answer = read_line(&reader);
            assert_eq!(answer, None);
            assert!(!answer.is_some_and(|line| is_yes(&line)));
        }

        /// A `y` padded to the size of an answer is a cut line, and a cut line is never an answer: not at the end of the
        /// input, and not when a line end follows the cut.
        #[test]
        fn a_cut_line_that_trims_to_a_yes_is_none() {
            let padded = |word: &str, end: &[u8]| {
                let (reader, mut writer) = std::io::pipe().expect("pipe");
                let mut bytes = word.as_bytes().to_vec();
                bytes.resize(MAX_ANSWER, b' ');
                bytes.extend_from_slice(end);
                writer.write_all(&bytes).expect("write");
                drop(writer);
                read_line(&reader)
            };
            assert_eq!(padded("y", b""), None);
            assert_eq!(padded("yes", b""), None);
            assert_eq!(padded("y", b"\n"), None);
            assert_eq!(padded("yes", b"\n"), None);
        }

        /// A line one byte under the size of an answer, with its line end, is whole and is read as it is.
        #[test]
        fn a_line_of_the_largest_size_with_its_line_end_is_an_answer() {
            let (reader, mut writer) = std::io::pipe().expect("pipe");
            let mut bytes = b"y".to_vec();
            bytes.resize(MAX_ANSWER - 1, b' ');
            bytes.push(b'\n');
            writer.write_all(&bytes).expect("write");
            // Closed, so that a guard that sent this line down the cut path would end the read at once and fail the
            // test, not wait on an open pipe.
            drop(writer);
            let line = read_line(&reader).expect("a line");
            assert!(is_yes(&line));
        }

        /// A `y` and a carriage return, then the end of the input, has no line end.
        #[test]
        fn a_carriage_return_is_not_a_line_end() {
            let (reader, mut writer) = std::io::pipe().expect("pipe");
            writer.write_all(b"y\r").expect("write");
            drop(writer);
            assert_eq!(read_line(&reader), None);
        }

        #[test]
        fn a_line_is_read_up_to_its_end_and_the_rest_is_dropped() {
            let (reader, mut writer) = std::io::pipe().expect("pipe");
            writer.write_all(b"y\nn\n").expect("write");
            assert_eq!(read_line(&reader).as_deref(), Some("y"));
        }

        #[test]
        fn a_long_answer_is_cut_and_is_not_a_yes() {
            let (reader, mut writer) = std::io::pipe().expect("pipe");
            writer.write_all(&[b'y'; MAX_ANSWER + 44]).expect("write");
            writer.write_all(b"\n").expect("write");
            let answer = read_line(&reader);
            assert_eq!(answer, None);
            assert!(!answer.is_some_and(|line| is_yes(&line)));
        }

        #[test]
        fn a_long_answer_is_told_apart_from_the_end_of_the_input() {
            let (reader, mut writer) = std::io::pipe().expect("pipe");
            writer.write_all(&[b'y'; MAX_ANSWER + 44]).expect("write");
            writer.write_all(b"\n").expect("write");
            assert!(matches!(read_line_kind(&reader), Read::TooLong));
            let (reader, mut writer) = std::io::pipe().expect("pipe");
            writer.write_all(b"y").expect("write");
            drop(writer);
            assert!(matches!(read_line_kind(&reader), Read::Closed));
        }

        #[test]
        fn the_drain_reads_what_arrives_inside_the_window_and_stops_at_its_end() {
            let (reader, mut writer) = std::io::pipe().expect("pipe");
            writer.write_all(b"y\n").expect("write");
            let started = std::time::Instant::now();
            drain_input(&reader, Duration::from_millis(150));
            assert!(started.elapsed() >= Duration::from_millis(150));
            // The pipe is empty now: a closed writer reads as the end.
            drop(writer);
            assert_eq!(read_line(&reader), None);
        }

        #[test]
        fn a_closed_input_does_not_hold_the_drain_for_the_window() {
            let (reader, writer) = std::io::pipe().expect("pipe");
            drop(writer);
            let started = std::time::Instant::now();
            drain_input(&reader, Duration::from_secs(5));
            assert!(started.elapsed() < Duration::from_secs(2));
        }

        /// A flush of something that is not a terminal fails, and the failure is not a reason to panic.
        #[test]
        fn a_flush_of_a_pipe_is_harmless() {
            let (reader, _writer) = std::io::pipe().expect("pipe");
            flush_input(&reader);
        }
    }

    #[cfg(target_os = "linux")]
    mod pty {
        use rustix::event::{poll, PollFd, PollFlags, Timespec};
        use rustix::fs::{open, Mode, OFlags};
        use rustix::pty::{grantpt, openpt, ptsname, unlockpt, OpenptFlags};
        use std::os::fd::{AsFd, OwnedFd};
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::time::{Duration, Instant};
        use workflow_core::ports::Reply;

        use super::super::{drop_within, flush_input, read_line_within, MAX_ANSWER};

        /// A bound on the time a test may take, there only to end a hang. What the tests assert is the order of events.
        const HANG_GUARD: Duration = Duration::from_secs(10);

        fn readable(fd: impl AsFd) -> bool {
            let none = Timespec::try_from(Duration::from_millis(50)).expect("timeout");
            let mut fds = [PollFd::new(&fd, PollFlags::IN)];
            poll(&mut fds, Some(&none)).expect("poll") > 0
                && fds[0].revents().contains(PollFlags::IN)
        }

        /// Bytes that were typed before the question are in the input queue. A flush of the input queue drops them.
        #[test]
        fn tcflush_drops_bytes_already_waiting_on_a_pty() {
            let master = openpt(OpenptFlags::RDWR | OpenptFlags::NOCTTY).expect("openpt");
            grantpt(&master).expect("grantpt");
            unlockpt(&master).expect("unlockpt");
            let name = ptsname(&master, Vec::new()).expect("ptsname");
            let slave = open(name, OFlags::RDWR | OFlags::NOCTTY, Mode::empty()).expect("slave");
            rustix::io::write(&master, b"y\n").expect("type");
            assert!(
                readable(&slave),
                "the typed line waits in the input of the terminal"
            );
            flush_input(&slave);
            assert!(!readable(&slave), "the flush dropped it");
        }

        /// A line typed just before the drop is counted, whenever the terminal hands it to the reader: the drop reads
        /// what is there and what arrives before it flushes, so no finished line is flushed without a note. A pty hands
        /// a written line over a moment later, which is the gap a count taken before a flush missed.
        #[test]
        fn a_line_typed_just_before_the_drop_is_always_counted() {
            let (master, slave) = terminal();
            for attempt in 0..50 {
                rustix::io::write(&master, b"early\n").expect("type");
                assert!(
                    drop_within(&slave, Duration::from_millis(30)),
                    "attempt {attempt}: the line was dropped with no note"
                );
                assert!(
                    !readable(&slave),
                    "attempt {attempt}: the line is still there"
                );
            }
        }

        /// A terminal in line mode, as the master that types into it and the slave that is read.
        fn terminal() -> (OwnedFd, OwnedFd) {
            let master = openpt(OpenptFlags::RDWR | OpenptFlags::NOCTTY).expect("openpt");
            grantpt(&master).expect("grantpt");
            unlockpt(&master).expect("unlockpt");
            let name = ptsname(&master, Vec::new()).expect("ptsname");
            let slave = open(name, OFlags::RDWR | OFlags::NOCTTY, Mode::empty()).expect("slave");
            (master, slave)
        }

        /// Types `y` and then Ctrl-D: the terminal hands the `y` over with no line end, and the input has not ended.
        fn type_y_and_ctrl_d(master: &OwnedFd) {
            rustix::io::write(master, b"y").expect("type y");
            std::thread::sleep(Duration::from_millis(100));
            rustix::io::write(master, b"\x04").expect("type Ctrl-D");
        }

        /// Types the Enter, and says before it does that it is being written, so that a reader that returns can tell
        /// whether its reply came before the Enter or because of it.
        fn type_enter(master: &OwnedFd, enter_written: &AtomicBool) {
            enter_written.store(true, Ordering::SeqCst);
            rustix::io::write(master, b"\n").expect("type Enter");
        }

        /// A `y` handed over by Ctrl-D late in the limit, and an Enter after it, is not an answer: the wait ends at the
        /// limit. The Enter comes while a wait that started its limit again after the Ctrl-D would still be open. The
        /// test is about the order of events: the reply was there before the Enter was written. The time it took is
        /// bounded only to end a hang.
        #[test]
        fn a_y_and_ctrl_d_and_an_enter_after_the_limit_is_timed_out() {
            let (master, slave) = terminal();
            let stop = AtomicBool::new(false);
            let enter_written = AtomicBool::new(false);
            let limit = Duration::from_millis(700);
            let started = Instant::now();
            let (reply, enter_came_first) = std::thread::scope(|scope| {
                let reader = scope.spawn(|| {
                    let reply = read_line_within(&slave, limit, &stop);
                    (reply, enter_written.load(Ordering::SeqCst))
                });
                // The `y` at 0.5 s and the Ctrl-D at 0.6 s of the 0.7 s limit, the Enter at 1.6 s.
                std::thread::sleep(Duration::from_millis(500));
                type_y_and_ctrl_d(&master);
                std::thread::sleep(Duration::from_millis(1000));
                type_enter(&master, &enter_written);
                reader.join().expect("the reader")
            });
            assert_eq!(reply, Reply::TimedOut);
            assert!(
                !enter_came_first,
                "the wait ended at the Enter, not at the limit"
            );
            assert!(started.elapsed() < HANG_GUARD);
        }

        /// A line longer than an answer, handed over by Ctrl-D with no Enter.
        fn type_a_long_line_and_ctrl_d(master: &OwnedFd) {
            rustix::io::write(master, &[b'a'; MAX_ANSWER + 44]).expect("type the line");
            std::thread::sleep(Duration::from_millis(100));
            rustix::io::write(master, b"\x04").expect("type Ctrl-D");
        }

        /// The tail of a line cut at the size of an answer does not hold the question past the limit: the reply is
        /// TimedOut (unanswered) at the limit, with no Enter typed before it.
        #[test]
        fn a_line_cut_at_the_size_of_an_answer_with_no_enter_is_timed_out_at_the_limit() {
            let (master, slave) = terminal();
            let stop = AtomicBool::new(false);
            let enter_written = AtomicBool::new(false);
            let limit = Duration::from_millis(700);
            let started = Instant::now();
            let (reply, enter_came_first) = std::thread::scope(|scope| {
                let reader = scope.spawn(|| {
                    let reply = read_line_within(&slave, limit, &stop);
                    (reply, enter_written.load(Ordering::SeqCst))
                });
                type_a_long_line_and_ctrl_d(&master);
                // Only a tail drop that does not wait is still reading at this Enter.
                std::thread::sleep(Duration::from_millis(1600));
                type_enter(&master, &enter_written);
                reader.join().expect("the reader")
            });
            assert_eq!(reply, Reply::TimedOut);
            assert!(
                !enter_came_first,
                "the reply came at the Enter, not at the limit"
            );
            assert!(started.elapsed() < HANG_GUARD);
        }

        /// The tail of a cut line does not hide the stop flag: the reply is Cancelled soon after the stop is set.
        #[test]
        fn a_line_cut_at_the_size_of_an_answer_with_no_enter_is_cancelled_at_the_stop() {
            let (master, slave) = terminal();
            let stop = AtomicBool::new(false);
            let enter_written = AtomicBool::new(false);
            let started = Instant::now();
            let (reply, enter_came_first) = std::thread::scope(|scope| {
                let reader = scope.spawn(|| {
                    let reply = read_line_within(&slave, Duration::from_secs(30), &stop);
                    (reply, enter_written.load(Ordering::SeqCst))
                });
                type_a_long_line_and_ctrl_d(&master);
                std::thread::sleep(Duration::from_millis(200));
                stop.store(true, Ordering::SeqCst);
                // The Enter comes 900 ms after the stop.
                std::thread::sleep(Duration::from_millis(900));
                type_enter(&master, &enter_written);
                reader.join().expect("the reader")
            });
            assert_eq!(reply, Reply::Cancelled);
            assert!(
                !enter_came_first,
                "the reply came at the Enter, not at the stop"
            );
            assert!(started.elapsed() < HANG_GUARD);
        }

        /// A `y` handed over by Ctrl-D, and then the stop flag, ends the wait as cancelled and not as a line.
        #[test]
        fn a_y_and_ctrl_d_and_then_the_stop_flag_is_cancelled() {
            let (master, slave) = terminal();
            let stop = AtomicBool::new(false);
            let enter_written = AtomicBool::new(false);
            let started = Instant::now();
            let (reply, enter_came_first) = std::thread::scope(|scope| {
                let reader = scope.spawn(|| {
                    let reply = read_line_within(&slave, Duration::from_secs(30), &stop);
                    (reply, enter_written.load(Ordering::SeqCst))
                });
                type_y_and_ctrl_d(&master);
                std::thread::sleep(Duration::from_millis(100));
                stop.store(true, Ordering::SeqCst);
                // The wait has ended by now. If it had not, this Enter would complete the line, and the test would
                // see a line and not hang.
                std::thread::sleep(Duration::from_millis(500));
                type_enter(&master, &enter_written);
                reader.join().expect("the reader")
            });
            assert_eq!(reply, Reply::Cancelled);
            assert!(
                !enter_came_first,
                "the reply came at the Enter, not at the stop"
            );
            assert!(started.elapsed() < HANG_GUARD);
        }

        /// The same `y` and Enter inside the limit, with a Ctrl-D between them, is an answer.
        #[test]
        fn a_y_and_ctrl_d_and_an_enter_inside_the_limit_is_a_line() {
            let (master, slave) = terminal();
            let stop = AtomicBool::new(false);
            let reply = std::thread::scope(|scope| {
                let reader =
                    scope.spawn(|| read_line_within(&slave, Duration::from_secs(30), &stop));
                type_y_and_ctrl_d(&master);
                std::thread::sleep(Duration::from_millis(100));
                rustix::io::write(&master, b"\n").expect("type Enter");
                reader.join().expect("the reader")
            });
            assert_eq!(reply, Reply::Line("y".to_string()));
        }
    }
}
