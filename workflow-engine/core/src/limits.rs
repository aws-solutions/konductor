// SPDX-License-Identifier: Apache-2.0
//! The fixed limits of the first release (spec: "Rules for every file" and "Keys").

/// A file over this many bytes is treated as not there.
pub const MAX_FILE_BYTES: usize = 262_144;
/// YAML nested deeper than this many collections is `YAML_UNSUPPORTED`.
pub const MAX_YAML_DEPTH: usize = 32;
/// `intent.outcome` has 1 to this many characters (code points).
pub const MAX_OUTCOME_CHARS: usize = 300;
/// A workflow has at least this many stages.
pub const MIN_STAGES: usize = 1;
/// A workflow has at most this many stages.
pub const MAX_STAGES: usize = 40;
/// `max_iterations` is at least this many passes.
pub const MIN_ITERATIONS: u32 = 2;
/// `max_iterations` is at most this many passes.
pub const MAX_LOOP_ITERATIONS: u32 = 20;
/// A workflow can start at most this many sessions in one run, the passes of its loops counted.
pub const MAX_LOOP_SESSIONS: usize = 100;
/// The instruction of a gate, and a person's answer or note, has at most this many characters (code points).
pub const MAX_GATE_TEXT_CHARS: usize = 2048;
/// A `human_input` stage asks at most this many questions.
pub const MAX_QUESTIONS: usize = 8;
/// `prompt` and the text of `prompt_file` have 1 to this many characters (code points).
pub const MAX_PROMPT_CHARS: usize = 32_768;
/// The goal text of a run has at most this many characters (code points). A longer goal is a usage error.
pub const MAX_GOAL_CHARS: usize = 2048;
/// A param other than `goal` has at most this many characters (code points). A longer value is a usage error.
pub const MAX_PARAM_CHARS: usize = 65_536;
/// A `with` value has at most this many characters (code points). A longer text is a file that the child reads.
pub const MAX_WITH_CHARS: usize = 4096;
/// A rendered stage prompt, as the harness is given it, has at most this many bytes (100 KiB). A longer one is a usage
/// error.
pub const MAX_PROMPT_BYTES: usize = 102_400;
/// A rendered prompt of a stage in a loop body has at most this many bytes, so the two lines of a repeat never take it
/// past [`MAX_PROMPT_BYTES`]. The margin is [`crate::prompt::REPEAT_LINES_MAX_BYTES`], 8 KiB.
pub const MAX_LOOP_PROMPT_BYTES: usize = MAX_PROMPT_BYTES - 8192;
/// An output file is hashed only up to this many bytes (16 MiB). A larger file is judged by its size and time.
pub const OUTPUT_HASH_FILE_BYTES: u64 = 16 * 1024 * 1024;
/// The outputs of one stage are hashed up to this many bytes in all (64 MiB), before the session and again after it.
pub const OUTPUT_HASH_TOTAL_BYTES: u64 = 64 * 1024 * 1024;
/// A stage may run for this many milliseconds of wall-clock time (30 minutes).
pub const STAGE_TIME_LIMIT_MS: u64 = 30 * 60 * 1000;
/// How long a gate waits for a person, on a monotonic clock. It is not part of the stage limit or of the hour that the
/// checks of a run share.
pub const GATE_WAIT_MS: u64 = 60 * 60 * 1000;
/// How often a gate that waits looks for a stop request and for an answer.
pub const GATE_LOOK_MS: u64 = 250;
/// The runner keeps this many bytes from the end of a session's stdout (1 MiB), because the result line is the last
/// line of the final message.
pub const MAX_SESSION_OUTPUT_BYTES: usize = 1_048_576;

/// How long a stopped session gets to end after the terminate signal before its process group is killed.
pub const KILL_GRACE_MS: u64 = 10_000;

/// The launcher keeps this many bytes from the end of a session's standard error (4 KiB), to show them under the
/// failure line. They also go, cleaned, to the stage's output file, and never to the run state.
pub const MAX_SESSION_STDERR_BYTES: usize = 4096;

/// A stage's output file keeps at most this many bytes from the end of the final message (1 MiB), the part that
/// `judge` reads.
pub const MAX_KEPT_FINAL_BYTES: usize = MAX_SESSION_OUTPUT_BYTES;
/// A session keeps at most this many bytes (7 MiB) of stage-file lines for what it printed as it ran, counted as
/// written, so that with the final message the file stays near 8 MiB. Past it a harness keeps one `cut` record and
/// nothing more.
pub const MAX_KEPT_STREAM_BYTES: usize = 7 * 1024 * 1024;
/// The newest this many runs of a workspace keep their stage output files. A start removes them from older runs.
pub const KEPT_STAGE_OUTPUT_RUNS: usize = 20;

/// A check may run for this many milliseconds (10 minutes) before it is stopped.
pub const CHECK_TIME_LIMIT_MS: u64 = 600_000;
/// The runner keeps this many bytes from the end of a check's standard output (256 KiB).
pub const MAX_CHECK_OUTPUT_BYTES: usize = 262_144;
/// All the checks of one run share this many milliseconds (one hour). A check that would start after it is spent is
/// `TIMEOUT` with no launch, and a running check gets what is left if that is less than its own limit.
pub const MAX_CHECK_RUN_MS: u64 = 3_600_000;
/// A `run` check has at least this many words: the program.
pub const MIN_RUN_WORDS: usize = 1;
/// A `run` check has at most this many words (the program and its arguments).
pub const MAX_RUN_WORDS: usize = 64;
/// A word of a `run` check has at most this many characters (code points).
pub const MAX_RUN_WORD_CHARS: usize = 4096;
/// The words of a `run` check have at most this many characters (code points) in all. The confirmation shows the command
/// whole, so this keeps what the user reads small.
pub const MAX_RUN_CHARS: usize = 8192;
/// A stage may list at most this many check ids in `done_when`.
pub const MAX_DONE_WHEN_IDS: usize = 64;
/// A failed check shows the last `ECHO_LINES` lines of its output on the terminal, standard output and standard error
/// together in the order the check wrote them. Each is cut to `ECHO_WIDTH` characters, so that a line is at most 200 with the two spaces it is indented by.
pub const ECHO_LINES: usize = 20;
/// See [`ECHO_LINES`].
pub const ECHO_WIDTH: usize = 198;
