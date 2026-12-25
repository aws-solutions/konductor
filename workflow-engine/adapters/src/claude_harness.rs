// SPDX-License-Identifier: Apache-2.0
//! The `claude` harness: one headless Claude Code session for each agent stage (spec: "Harness invocation").
//!
//! The session is `claude -p "<prompt>" --output-format stream-json --verbose --agent <id> [--allowedTools
//! "<rule>,<rule>"]`, started in the project root through the [`ProcessLauncher`] port. `claude` refuses stream-json
//! under `-p` without `--verbose`. Its standard output is one JSON message per line, and its final message is the
//! `result` field of the last `result` message.
//!
//! **The stream.** As the session prints, each assistant text and each tool use becomes a console line and a record
//! for the stage's output file ([`stream_records`]). A tool use keeps its whole name and a summary of at most 200
//! bytes of what it was called on. Thinking blocks, tool results and every other message give nothing, so a tool
//! result body never reaches the file or the console. A line the launcher cut at 64 KiB does not parse, and gives one
//! `note` record and none of its text. A `control_request` gives one `note` too, since the engine never answers one.
//!
//! **Argument order.** The prompt comes right after `-p`, and `--allowedTools` comes last, because the flag takes a
//! list and would read any argument after it as another rule.
//!
//! **Permissions (D19).** `--agent` makes the session run as the stage's agent, and the `tools` of that agent cap what
//! the session has. The runner passes one `--allowedTools` rule for each tool in that list ([`tool_rules`]), so the
//! tools the definition makes available run without asking, and nothing else does. It passes no permission mode and no
//! flag that skips permission checks. The user's settings can still deny a tool in the list.
//!
//! **The reply.** Output with no `result` message that parses, or whose last one has no string `result`, gives an
//! empty final message and one line on standard error. The exit status then decides: not 0 is a failed session, and 0
//! is a missing result line. A last `result` message with `is_error: true` is a failed session, even when the exit
//! status is 0. The launcher keeps the last 16 MiB of the output. A `result` message longer than that does not parse
//! there, but the stream tap saw the first 64 KiB of it, so a session that exited 0 is read from that start when its
//! `result` is complete in it and the line is a `result` message ([`read_head_result`]). Otherwise it is a missing
//! result, with a note that says the output was truncated. A session that exited with another status stays a failure.
//!
//! **Standard error.** When a session fails, the last 4 KiB of its standard error are printed under the failure line,
//! through `note`, as for Kiro CLI. The tail and each note are also in the outcome, for the stage's output file, where
//! the runner cleans them. They never reach the run state.
//!
//! **Typed input.** A stage with `typed_input: true`, in a run whose harness was given a [`StageInputs`], runs as
//! `claude -p --input-format stream-json ... --replay-user-messages --permission-prompts none --session-id <uuid>`
//! ([`typed_args`]). The prompt is the first line on standard input, and no typed text is ever an argument. The end of
//! each turn is its `result` message: the queued messages go as the next turn, or with none the input is closed and
//! the stage is judged on its last `result`, under one time limit for the whole session ([`workflow_core::input`]).
//! The `outputs` each turn's result reported are kept as `turn_outputs`, so the stage's outputs are those of every
//! turn. Each typed message is an `input` record, cleaned. It needs Claude Code [`MIN_TYPED_INPUT_VERSION`] or later, read
//! once per run with `claude --version`. With an older one, or none that reads, the stage runs as without typed input,
//! with one note. A run with no [`StageInputs`], such as `flow run` in a terminal, never takes typed input, and such a
//! stage gets one note that says so ([`TYPED_INPUT_VIEW_ONLY`]).
//!
//! The trust re-check is not here. The runner puts `GuardedHarness` in front of this harness.

use std::sync::{Arc, Mutex, PoisonError};

use workflow_core::events::{
    clean_kept_text, clean_tool_summary, cut_line, ConsoleTap, ConsoleTaps,
};
use workflow_core::input::{OpenStage, StageInputs, TurnEnd, Turns, UserLines};
use workflow_core::json::{self, Json};
use workflow_core::limits::MAX_KEPT_STREAM_BYTES;
use workflow_core::parse_result;
use workflow_core::ports::{
    AgentCatalog, AgentTools, Clock, Harness, InputPipe, Launch, LaunchEnd, ProcessGroup,
    ProcessLauncher, Runner, Session, SessionEnd, SessionOutcome, StreamKind, StreamRecord,
};
use workflow_core::trust::plain;

use crate::agent_catalog::FileAgentCatalog;
use crate::clock::SystemClock;
use crate::kiro_harness::tell;
use crate::marker::random_bytes;

/// The first Claude Code that takes `--permission-prompts`, which typed input needs.
pub const MIN_TYPED_INPUT_VERSION: (u32, u32, u32) = (2, 1, 259);

/// The note for a run whose Claude Code is older than [`MIN_TYPED_INPUT_VERSION`].
pub const TYPED_INPUT_TOO_OLD: &str = "Typed messages need Claude Code 2.1.259 or later.";

/// The note for a stage with `typed_input: true` in a run that takes no typed input, such as `flow run` in a terminal.
pub const TYPED_INPUT_VIEW_ONLY: &str =
    "it takes typed messages only in a run that `flow view` started, so it runs as any other stage here.";

/// The note for a run whose `claude --version` failed or printed no version.
pub const TYPED_INPUT_VERSION_UNREAD: &str =
    "Typed messages are off, because the runner could not read the version of Claude Code.";

/// How long `claude --version` may take.
const VERSION_TIME_LIMIT_MS: u64 = 10_000;

/// How much of a session's standard output this harness keeps: the last 16 MiB. The last `result` message is read
/// whole, and it holds `usage`, `modelUsage` and `permission_denials`, which can hold the full content of every denied
/// call. The shared cap of 1 MiB would cut the start of a long one, and `result` with it. A `result` message that
/// still passes it is read from the start the stream tap saw, or reported as truncated. The launcher holds
/// up to twice this in memory while the session runs, and a copy of it as text when it ends, so a session costs at most
/// about 80 MiB, once, and no session runs at the same time as another. The stream records it keeps add up to 7 MiB,
/// and the stage-file text built from them up to about 8 MiB more. A test reply of 17 MiB peaked at 56 MiB of
/// resident memory in a debug build.
pub const KEEP_OUTPUT_BYTES: usize = 16 * 1024 * 1024;

/// The most bytes of the summary a `tool` record keeps of what a tool was called on.
pub const MAX_TOOL_SUMMARY_BYTES: usize = 200;

/// The fields of a tool call's input that say what it was called on, in the order they are looked for. A call with
/// none of them keeps only its name.
const SUMMARY_FIELDS: [&str; 7] = [
    "file_path",
    "path",
    "command",
    "pattern",
    "url",
    "query",
    "description",
];

/// The `note` record for a stream line that is not JSON.
pub const UNREAD_EVENT: &str = "A long event was not shown: the line was over 64 KiB, or not JSON.";

/// The `note` record for a `control_request` the session sent.
pub const UNANSWERED_REQUEST: &str = "The session asked for an answer the engine does not give.";

/// What the runner passes as `--allowedTools` for one agent definition.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ToolRules {
    /// No flag: the definition has no `tools` key (every tool is available and none is pre-approved), or an empty list.
    None,
    /// The rules, one for each tool, in list order, each once.
    Rules(Vec<String>),
    /// No flag, because the list cannot be passed without the risk of granting more than it names. The text says why
    /// and names the item.
    Unknown(String),
}

/// Whether `name` is a tool name that can go into the comma-separated `--allowedTools` argument unchanged: letters,
/// digits and `_ * : . -`, and not starting with `-`. A space or a comma would make Claude read one item as two, and a
/// leading `-` could be read as a flag of its own, so no real tool name starts with one.
pub fn is_rule_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '*' | ':' | '.' | '-'))
}

/// The rules for one item of a `tools` list. `Agent(a, b)` is `Agent(a)` and `Agent(b)`. Any other name is its own rule
/// when it is a plain name, so `Agent` and `mcp__x__*` pass through. `None` for anything else.
fn item_rules(item: &str) -> Option<Vec<String>> {
    if let Some(inner) = item
        .strip_prefix("Agent(")
        .and_then(|rest| rest.strip_suffix(')'))
    {
        let names: Vec<&str> = inner.split(',').map(str::trim).collect();
        return names
            .iter()
            .all(|n| is_rule_name(n))
            .then(|| names.iter().map(|n| format!("Agent({n})")).collect());
    }
    is_rule_name(item).then(|| vec![item.to_string()])
}

/// The `--allowedTools` rules for the tools of an agent definition. One item that cannot be mapped makes the whole list
/// [`ToolRules::Unknown`], so the session gets less and never more.
pub fn tool_rules(tools: &AgentTools) -> ToolRules {
    let names = match tools {
        AgentTools::Listed(names) => names,
        AgentTools::EveryToolNonePreApproved => return ToolRules::None,
        AgentTools::Unknown(why) => return ToolRules::Unknown(why.clone()),
    };
    let mut rules: Vec<String> = Vec::new();
    for item in names {
        let Some(found) = item_rules(item) else {
            return ToolRules::Unknown(format!(
                "the tool `{}` in its `tools` key is not a form the runner can pass as an `--allowedTools` rule",
                plain(item)
            ));
        };
        for rule in found {
            if !rules.contains(&rule) {
                rules.push(rule);
            }
        }
    }
    if rules.is_empty() {
        ToolRules::None
    } else {
        ToolRules::Rules(rules)
    }
}

/// The arguments of `claude` for one stage.
pub fn claude_args(agent: &str, rules: &[String], prompt: &str) -> Vec<String> {
    let mut args = vec![
        "-p".to_string(),
        prompt.to_string(),
        "--output-format".to_string(),
        "stream-json".to_string(),
        "--verbose".to_string(),
        "--agent".to_string(),
        agent.to_string(),
    ];
    if !rules.is_empty() {
        args.push("--allowedTools".to_string());
        args.push(rules.join(","));
    }
    args
}

/// The arguments of `claude` for a stage that takes typed input. There is no prompt argument: the prompt and every typed
/// message come on standard input. `--permission-prompts none` denies any permission prompt nothing else answers, and
/// no flag that skips permission checks is passed.
pub fn typed_args(agent: &str, rules: &[String], session_id: &str) -> Vec<String> {
    let mut args: Vec<String> = [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--replay-user-messages",
        "--permission-prompts",
        "none",
        "--session-id",
        session_id,
        "--agent",
        agent,
    ]
    .iter()
    .map(|arg| (*arg).to_string())
    .collect();
    if !rules.is_empty() {
        args.push("--allowedTools".to_string());
        args.push(rules.join(","));
    }
    args
}

/// The version `claude --version` printed, from its first word that starts with a digit, such as `2.1.259 (Claude
/// Code)` or `claude 2.1.346.1969 (...)`. A fourth numeric part is a build number and is not compared.
pub fn claude_version(text: &str) -> Option<(u32, u32, u32)> {
    let word = text
        .split_whitespace()
        .find(|word| word.starts_with(|c: char| c.is_ascii_digit()))?;
    let mut parts = word.split('.').map(|part| part.parse::<u32>().ok());
    let version = (parts.next()??, parts.next()??, parts.next()??);
    match parts.next() {
        None => Some(version),
        Some(Some(_)) => parts.next().is_none().then_some(version),
        Some(None) => None,
    }
}

/// A random version 4 UUID, for `--session-id`.
fn session_uuid(mut bytes: [u8; 16]) -> String {
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    )
}

/// What the last `result` message of `claude -p --output-format stream-json` held.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Reply {
    /// The `result` field.
    Result(String),
    /// A message with `is_error: true`. The text is its `result`, or else its `subtype`, or empty.
    Failed(String),
    /// No `result` message that parses, or no string `result` in the last one.
    Unreadable,
}

/// Reads the reply of a session from the last line that is a `result` message. A task notification can follow a
/// result and start another turn, so the last one wins. A line that does not parse, such as a first line the tail cut,
/// is skipped.
pub fn read_reply(stdout: &str) -> Reply {
    let Some(value) = stdout
        .lines()
        .rev()
        .filter_map(|line| json::parse(line).ok())
        .find(|value| value.get("type").and_then(Json::as_str) == Some("result"))
    else {
        return Reply::Unreadable;
    };
    let text = |key: &str| value.get(key).and_then(Json::as_str).map(str::to_string);
    if value.get("is_error") == Some(&Json::Bool(true)) {
        return Reply::Failed(
            text("result")
                .or_else(|| text("subtype"))
                .unwrap_or_default(),
        );
    }
    match text("result") {
        Some(result) => Reply::Result(result),
        None => Reply::Unreadable,
    }
}

/// The records one line of the stream gives. An `assistant` message gives an `out` record for each text block and a
/// `tool` record for each tool use, in order. A line that is not JSON gives one `note` record and none of its text,
/// since a cut line can hold the start of a tool result. A `control_request` gives one `note`: the engine never answers
/// one, so that typed text cannot approve anything, and the note says why such a session waits.
pub fn stream_records(line: &str) -> Vec<StreamRecord> {
    if line.trim().is_empty() {
        return Vec::new();
    }
    let Ok(value) = json::parse(line) else {
        let text = if head_is(line, "control_request", &[]) {
            UNANSWERED_REQUEST
        } else {
            UNREAD_EVENT
        };
        return vec![StreamRecord {
            kind: StreamKind::Note,
            text: text.to_string(),
        }];
    };
    if value.get("type").and_then(Json::as_str) == Some("control_request") {
        return vec![StreamRecord {
            kind: StreamKind::Note,
            text: UNANSWERED_REQUEST.to_string(),
        }];
    }
    if value.get("type").and_then(Json::as_str) != Some("assistant") {
        return Vec::new();
    }
    value
        .get("message")
        .and_then(|message| message.get("content"))
        .and_then(Json::as_array)
        .map_or_else(Vec::new, |blocks| {
            blocks.iter().filter_map(block_record).collect()
        })
}

fn block_record(block: &Json) -> Option<StreamRecord> {
    let (kind, text) = match block.get("type")?.as_str()? {
        "text" => (StreamKind::Out, block.get("text")?.as_str()?.to_string()),
        "tool_use" => {
            let name = block.get("name")?.as_str()?;
            let summary = block.get("input").and_then(|input| {
                SUMMARY_FIELDS
                    .iter()
                    .find_map(|field| Some((*field, input.get(field)?.as_str()?)))
            });
            let text = match summary {
                Some((field, summary)) => format!("{name}: {}", tool_summary(field, summary)),
                None => name.to_string(),
            };
            (StreamKind::Tool, text)
        }
        _ => return None,
    };
    (!text.trim().is_empty()).then_some(StreamRecord { kind, text })
}

/// `text` of the input `field` on one line, cleaned and then cut to [`MAX_TOOL_SUMMARY_BYTES`], so the cut never leaves
/// part of a secret to be judged alone.
fn tool_summary(field: &str, text: &str) -> String {
    let one_line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    cut_line(
        &clean_tool_summary(&one_line, field == "command"),
        MAX_TOOL_SUMMARY_BYTES,
    )
    .to_string()
}

/// The console lines of a record: each line of an agent's text, and one marked line for anything else.
fn console_lines(record: &StreamRecord) -> Vec<String> {
    match record.kind {
        StreamKind::Out => record.text.lines().map(str::to_string).collect(),
        StreamKind::Input => record
            .text
            .lines()
            .map(|line| format!("[input] {line}"))
            .collect(),
        kind => vec![format!("[{}] {}", kind.as_str(), record.text)],
    }
}

/// The bytes `record` takes as one line of the stage's output file, so the cap counts what is written, escapes and
/// all, and not only the text.
fn file_bytes(record: &StreamRecord) -> usize {
    let mut line = Json::object();
    line.insert("kind", Json::str(record.kind.as_str()));
    line.insert("text", Json::str(&record.text));
    line.compact().len() + 1
}

/// What the stream tap of one session keeps.
#[derive(Debug, Default)]
struct Kept {
    records: Vec<StreamRecord>,
    bytes: usize,
    full: bool,
    /// The reply read from the start of the last cut `result` message, for one too long to keep. `None` when that
    /// line holds no complete `result`.
    cut_reply: Option<Reply>,
    /// Told the end of each turn, for a session that takes typed input.
    turns: Option<Turns>,
    /// The `outputs` each turn's result reported, in first-seen order, for a session that takes typed input.
    turn_outputs: Vec<String>,
    /// How many `result` lines a session that takes typed input printed, and how many typed turns were sent after
    /// one. Each turn ends with one `result`, so fewer results than turns plus one means the last turn has none.
    results: usize,
    typed_turns: usize,
    /// How many typed-session `result` lines were cut before their result string ended, so their outputs are lost.
    cut_turns: usize,
}

impl Kept {
    /// Keeps `record`, cleaned, while the stage-file lines kept stay within `cap` bytes. The first record past it is
    /// one `cut` record, and nothing is kept after that.
    fn push(&mut self, record: StreamRecord, cap: usize) {
        if self.full {
            return;
        }
        let record = StreamRecord {
            kind: record.kind,
            text: clean_kept_text(&record.text),
        };
        let bytes = file_bytes(&record);
        if self.bytes + bytes > cap {
            self.full = true;
            self.records.push(StreamRecord {
                kind: StreamKind::Cut,
                text: "Later lines of the session were not kept.".to_string(),
            });
            return;
        }
        self.bytes += bytes;
        self.records.push(record);
    }

    /// Keeps the `outputs` that the result `text` of one turn reports, each once. A result line that is missing or
    /// not valid adds none.
    fn keep_turn_outputs(&mut self, text: &str) {
        if let Ok(result) = parse_result(text) {
            for path in result.outputs {
                if !self.turn_outputs.contains(&path) {
                    self.turn_outputs.push(path);
                }
            }
        }
    }

    /// Reads one line of the stream: keeps its records and gives their console lines to `console`. A `result` line ends
    /// a turn, and the typed messages that go as the next turn are kept after it.
    fn read_line(&mut self, line: &str, console: Option<&ConsoleTap>, cap: usize) {
        let mut records = stream_records(line);
        let cut = records
            .first()
            .is_some_and(|r| r.kind == StreamKind::Note && r.text == UNREAD_EVENT);
        if cut && starts_as_result(line) {
            self.cut_reply = read_head_result(line);
        }
        if self.turns.is_some() && is_result_line(line, cut) {
            // A cut line gives its outputs only when its result string ends inside the kept start.
            let reply = if cut {
                read_head_result(line)
            } else {
                Some(read_reply(line))
            };
            if let Some(Reply::Result(text)) = &reply {
                self.keep_turn_outputs(text);
            }
            if cut && !matches!(reply, Some(Reply::Result(_) | Reply::Failed(_))) {
                self.cut_turns += 1;
            }
            self.results += 1;
            if let Some(turns) = &self.turns {
                // shortcut: a cut line whose start does not reach is_error counts as a turn that worked. Keep the
                // line's last bytes too if failed long turns show up.
                // A turn that failed sends nothing more, so its queued messages are given back as unsent.
                let end = if matches!(reply, Some(Reply::Failed(_))) {
                    turns.turn_failed()
                } else {
                    turns.turn_ended()
                };
                if let TurnEnd::Next(messages) = end {
                    self.typed_turns += 1;
                    records.extend(messages.into_iter().map(input_record));
                }
            }
        }
        for record in records {
            if let Some(console) = console {
                for text in console_lines(&record) {
                    console.line(&text);
                }
            }
            self.push(record, cap);
        }
    }
}

/// Whether `line` is a `result` message. `cut` says it did not parse, so only its start can tell.
fn is_result_line(line: &str, cut: bool) -> bool {
    if cut {
        return starts_as_result(line);
    }
    json::parse(line).is_ok_and(|value| value.get("type").and_then(Json::as_str) == Some("result"))
}

fn input_record(text: String) -> StreamRecord {
    StreamRecord {
        kind: StreamKind::Input,
        text,
    }
}

/// The tap a session's standard output goes through: each line is read into `kept`, and its console lines go on to
/// `console`.
fn stream_tap(kept: Arc<Mutex<Kept>>, console: Option<ConsoleTap>) -> ConsoleTap {
    ConsoleTap::new(Arc::new(move |line: &str| {
        kept.lock()
            .unwrap_or_else(PoisonError::into_inner)
            .read_line(line, console.as_ref(), MAX_KEPT_STREAM_BYTES);
    }))
}

/// The `result` string of a reply whose start was kept but whose end was not: the first bytes of one line.
///
/// This is a bounded scan of the top-level object, not a pattern search over the text. It reads keys and skips values
/// one by one, so a `"result"` inside another field's string or object is never taken. It returns `None` when the head
/// is not the start of an object, when the `result` string does not end inside the head, or when it holds a malformed
/// escape. A top-level `"is_error": true` before `result` gives [`Reply::Failed`].
pub fn read_head_result(head: &str) -> Option<Reply> {
    let bytes = head.as_bytes();
    let mut at = 0;
    skip_space(bytes, &mut at);
    if bytes.get(at) != Some(&b'{') {
        return None;
    }
    at += 1;
    let mut failed = false;
    loop {
        skip_space(bytes, &mut at);
        let key = read_string(bytes, &mut at)?;
        skip_space(bytes, &mut at);
        if bytes.get(at) != Some(&b':') {
            return None;
        }
        at += 1;
        skip_space(bytes, &mut at);
        match key.as_str() {
            "result" => {
                let result = read_string(bytes, &mut at)?;
                return Some(if failed {
                    Reply::Failed(result)
                } else {
                    Reply::Result(result)
                });
            }
            "is_error" => {
                if bytes[at..].starts_with(b"true") {
                    failed = true;
                }
                skip_value(bytes, &mut at)?;
            }
            _ => skip_value(bytes, &mut at)?,
        }
        skip_space(bytes, &mut at);
        if bytes.get(at) != Some(&b',') {
            return None;
        }
        at += 1;
    }
}

/// Whether the start of a line that did not parse is a `result` message. A later cut `result` replaces the reply read
/// from an earlier one, even when its own is not in its head.
fn starts_as_result(head: &str) -> bool {
    head_is(head, "result", &["result", "duration_api_ms"])
}

/// Whether the top level of the start of a cut line, read key by key as [`read_head_result`] reads it, has `type` with
/// the value `kind`, or one of `markers` before any `type`. Claude Code 2.1.346 writes `duration_api_ms` first and
/// `type` after `result`, so a long `permission_denials` or `result` can leave both past the cut. A `type` with another
/// value first says the line is something else.
fn head_is(head: &str, kind: &str, markers: &[&str]) -> bool {
    let bytes = head.as_bytes();
    let mut at = 0;
    skip_space(bytes, &mut at);
    if bytes.get(at) != Some(&b'{') {
        return false;
    }
    at += 1;
    loop {
        skip_space(bytes, &mut at);
        let Some(key) = read_string(bytes, &mut at) else {
            return false;
        };
        skip_space(bytes, &mut at);
        if bytes.get(at) != Some(&b':') {
            return false;
        }
        at += 1;
        skip_space(bytes, &mut at);
        if key == "type" {
            return read_string(bytes, &mut at).as_deref() == Some(kind);
        }
        if markers.contains(&key.as_str()) {
            return true;
        }
        if skip_value(bytes, &mut at).is_none() {
            return false;
        }
        skip_space(bytes, &mut at);
        if bytes.get(at) != Some(&b',') {
            return false;
        }
        at += 1;
    }
}

fn skip_space(bytes: &[u8], at: &mut usize) {
    while matches!(bytes.get(*at), Some(b' ' | b'\t' | b'\n' | b'\r')) {
        *at += 1;
    }
}

/// Reads a JSON string that starts at `at` with its quote, and leaves `at` after the closing quote. `None` at the end
/// of the input, for a raw control character, or for a bad escape.
fn read_string(bytes: &[u8], at: &mut usize) -> Option<String> {
    if bytes.get(*at) != Some(&b'"') {
        return None;
    }
    let mut i = *at + 1;
    let mut out: Vec<u8> = Vec::new();
    loop {
        let byte = *bytes.get(i)?;
        i += 1;
        match byte {
            b'"' => {
                *at = i;
                return String::from_utf8(out).ok();
            }
            0..=0x1f => return None,
            b'\\' => {
                let escape = *bytes.get(i)?;
                i += 1;
                let ch = match escape {
                    b'"' => '"',
                    b'\\' => '\\',
                    b'/' => '/',
                    b'b' => '\u{8}',
                    b'f' => '\u{c}',
                    b'n' => '\n',
                    b'r' => '\r',
                    b't' => '\t',
                    b'u' => {
                        let first = read_hex4(bytes, &mut i)?;
                        let code = if (0xd800..0xdc00).contains(&first) {
                            // A high surrogate must be followed by `\u` and a low one.
                            if bytes.get(i) != Some(&b'\\') || bytes.get(i + 1) != Some(&b'u') {
                                return None;
                            }
                            i += 2;
                            let second = read_hex4(bytes, &mut i)?;
                            if !(0xdc00..0xe000).contains(&second) {
                                return None;
                            }
                            0x10000 + ((first - 0xd800) << 10) + (second - 0xdc00)
                        } else {
                            first
                        };
                        char::from_u32(code)?
                    }
                    _ => return None,
                };
                let mut buffer = [0u8; 4];
                out.extend_from_slice(ch.encode_utf8(&mut buffer).as_bytes());
            }
            other => out.push(other),
        }
    }
}

fn read_hex4(bytes: &[u8], at: &mut usize) -> Option<u32> {
    let digits = bytes.get(*at..*at + 4)?;
    let text = std::str::from_utf8(digits).ok()?;
    let value = u32::from_str_radix(text, 16).ok()?;
    *at += 4;
    Some(value)
}

/// Skips one JSON value that starts at `at`: a string, a number or literal, or an array or object with its contents.
/// `None` when the input ends first.
fn skip_value(bytes: &[u8], at: &mut usize) -> Option<()> {
    match *bytes.get(*at)? {
        b'"' => {
            read_string(bytes, at)?;
        }
        b'{' | b'[' => {
            let mut depth = 0usize;
            loop {
                match *bytes.get(*at)? {
                    b'"' => {
                        read_string(bytes, at)?;
                        continue;
                    }
                    b'{' | b'[' => depth += 1,
                    b'}' | b']' => depth -= 1,
                    _ => {}
                }
                *at += 1;
                if depth == 0 {
                    break;
                }
            }
        }
        _ => {
            // A number, `true`, `false` or `null`: it ends at a comma, a closing bracket or white space, and the input
            // must go on past it, or the value may be cut short.
            while !matches!(
                bytes.get(*at)?,
                b',' | b'}' | b']' | b' ' | b'\t' | b'\n' | b'\r'
            ) {
                *at += 1;
            }
        }
    }
    Some(())
}

/// Runs each agent stage in a headless Claude Code session.
pub struct ClaudeHarness<'a> {
    launcher: &'a mut dyn ProcessLauncher,
    catalog: &'a FileAgentCatalog,
    program: String,
    /// The folder a session starts in: the project root (D25).
    cwd: String,
    /// Told one line when a session does not end well, with the stage and why.
    note: Box<dyn FnMut(&str) + 'a>,
    /// Where the console lines of a session go as it prints them. `None` keeps them for the stage's output file only.
    console: Option<ConsoleTaps>,
    /// The typed input of the run. `None` takes none.
    input: Option<StageInputs>,
    /// Whether this `claude` can take typed input, once it was asked.
    typed_ok: Option<bool>,
}

impl<'a> ClaudeHarness<'a> {
    /// `program` is `claude`, or the path of another program in a test. `catalog` must look where Claude Code does: the
    /// project root and the folders above it up to the git top folder (the filesystem root with none), then the home folder.
    pub fn new(
        launcher: &'a mut dyn ProcessLauncher,
        catalog: &'a FileAgentCatalog,
        program: &str,
        cwd: &str,
        note: Box<dyn FnMut(&str) + 'a>,
    ) -> ClaudeHarness<'a> {
        ClaudeHarness {
            launcher,
            catalog,
            program: program.to_string(),
            cwd: cwd.to_string(),
            note,
            console: None,
            input: None,
            typed_ok: None,
        }
    }

    /// The harness gives the console lines of each session to the tap that `console` makes for the stage.
    pub fn with_console(mut self, console: Option<ConsoleTaps>) -> ClaudeHarness<'a> {
        self.console = console;
        self
    }

    /// Each stage is opened in `input`, taking typed messages when its recipe turns them on and this `claude` can.
    pub fn with_input(mut self, input: Option<StageInputs>) -> ClaudeHarness<'a> {
        self.input = input;
        self
    }

    /// Whether this `claude` is [`MIN_TYPED_INPUT_VERSION`] or later. It is asked once. An older one, or one whose
    /// version cannot be read, gets one note that says which.
    fn takes_typed_input(&mut self, notes: &mut Vec<String>) -> bool {
        if let Some(ok) = self.typed_ok {
            return ok;
        }
        let args = vec!["--version".to_string()];
        let launched = self.launcher.launch(
            &Launch {
                program: &self.program,
                args: &args,
                cwd: &self.cwd,
                time_limit_ms: VERSION_TIME_LIMIT_MS,
                keep_output_bytes: 4096,
                keep_head_bytes: 0,
                merge_errors: false,
                input: None,
            },
            &mut |_| Ok(()),
        );
        let version = (launched.end == LaunchEnd::Exited(0))
            .then(|| claude_version(&launched.output))
            .flatten();
        let ok = version.is_some_and(|v| v >= MIN_TYPED_INPUT_VERSION);
        if !ok {
            let note = if version.is_some() {
                TYPED_INPUT_TOO_OLD
            } else {
                TYPED_INPUT_VERSION_UNREAD
            };
            tell(&mut *self.note, notes, note.to_string(), None);
        }
        self.typed_ok = Some(ok);
        ok
    }

    fn refuse(&mut self, stage: &str, why: &str) -> SessionOutcome {
        let mut notes = Vec::new();
        tell(
            &mut *self.note,
            &mut notes,
            format!("stage `{stage}` did not start: {why}"),
            None,
        );
        SessionOutcome {
            end: SessionEnd::NotStarted,
            final_message: String::new(),
            errors_tail: String::new(),
            notes,
            stream: Vec::new(),
            final_cut: false,
            errors_cut: false,
            turn_outputs: Vec::new(),
        }
    }
}

impl Harness for ClaudeHarness<'_> {
    fn run_session(&mut self, session: &Session) -> SessionOutcome {
        self.run_session_recorded(session, &mut |_| Ok(()))
    }

    fn run_session_recorded(
        &mut self,
        session: &Session,
        started: &mut dyn FnMut(&ProcessGroup) -> Result<(), String>,
    ) -> SessionOutcome {
        let stage = session.stage;
        let Some(definition) = self
            .catalog
            .definitions(session.agent)
            .into_iter()
            .find(|d| d.runner == Runner::Claude)
        else {
            return self.refuse(
                stage,
                &format!("Claude Code cannot see the agent `{}`.", session.agent),
            );
        };
        let mut notes = Vec::new();
        let rules = match tool_rules(&definition.tools) {
            ToolRules::Rules(rules) => rules,
            ToolRules::None => Vec::new(),
            ToolRules::Unknown(why) => {
                tell(
                    &mut *self.note,
                    &mut notes,
                    format!(
                        "stage `{stage}`: no tool is pre-approved for the session, because {why}."
                    ),
                    None,
                );
                Vec::new()
            }
        };
        if session.typed_input && self.input.is_none() {
            tell(
                &mut *self.note,
                &mut notes,
                format!("stage `{stage}`: {TYPED_INPUT_VIEW_ONLY}"),
                None,
            );
        }
        let wanted = session.typed_input && self.input.is_some();
        let typed_id = (wanted && self.takes_typed_input(&mut notes))
            .then(|| random_bytes().ok().map(session_uuid))
            .flatten();
        let open: Option<OpenStage> = self
            .input
            .as_ref()
            .map(|input| input.open(stage, typed_id.is_some()));
        let args = match &typed_id {
            Some(id) => typed_args(session.agent, &rules, id),
            None => claude_args(session.agent, &rules, session.prompt),
        };
        let typed = typed_id.as_ref().and(open.as_ref());
        if let Some(open) = typed {
            open.set_ends_at(SystemClock.now_ms().saturating_add(session.time_limit_ms));
        }
        let console = self.console.as_ref().map(|taps| taps.tap(stage));
        let kept = Arc::new(Mutex::new(Kept {
            turns: typed.map(OpenStage::turns),
            ..Kept::default()
        }));
        let attach = |writer: UserLines| {
            if let Some(open) = typed {
                open.attach(writer, session.prompt);
            }
        };
        let launched = self.launcher.launch_tapped(
            &Launch {
                program: &self.program,
                args: &args,
                cwd: &self.cwd,
                time_limit_ms: session.time_limit_ms,
                keep_output_bytes: KEEP_OUTPUT_BYTES,
                keep_head_bytes: 0,
                merge_errors: false,
                input: typed.map(|_| InputPipe(&attach)),
            },
            &stream_tap(Arc::clone(&kept), console.clone()),
            started,
        );
        if let Some(console) = &console {
            console.close();
        }
        let typed_session = typed.is_some();
        let unsent = open.map(OpenStage::close).unwrap_or_default();
        let mut kept = std::mem::take(&mut *kept.lock().unwrap_or_else(PoisonError::into_inner));
        if !unsent.is_empty() {
            let count = unsent.len();
            for text in unsent {
                kept.push(input_record(text), MAX_KEPT_STREAM_BYTES);
            }
            tell(
                &mut *self.note,
                &mut notes,
                format!(
                    "stage `{stage}`: {count} typed message(s) were not sent, because the session ended or stopped reading first. If it stopped reading, one turn that was being written may still reach it."
                ),
                None,
            );
        }
        if kept.cut_turns > 0 {
            let count = kept.cut_turns;
            tell(
                &mut *self.note,
                &mut notes,
                format!(
                    "stage `{stage}`: {count} typed turn(s) printed a result too long to read, so their outputs are not known."
                ),
                None,
            );
        }
        // Each turn ends with one `result`, so a typed session with fewer results than turns has none for its last
        // turn, and the reply read from the output would be an earlier turn's.
        let last_turn_unanswered =
            typed_session && kept.typed_turns > 0 && kept.results < kept.typed_turns + 1;
        if last_turn_unanswered {
            kept.cut_reply = None;
            tell(
                &mut *self.note,
                &mut notes,
                format!(
                    "stage `{stage}`: the last typed turn printed no `result`, so no earlier reply is judged."
                ),
                None,
            );
        }
        let errors = Some(launched.errors.as_str());
        let mut say =
            |line: String, errors: Option<&str>| tell(&mut *self.note, &mut notes, line, errors);
        let reply = if last_turn_unanswered {
            Reply::Unreadable
        } else {
            read_reply(&launched.output)
        };
        let (end, final_message) = match launched.end {
            LaunchEnd::Exited(code) => match reply {
                Reply::Result(result) => {
                    if code != 0 {
                        say(
                            format!(
                                "stage `{stage}`: the Claude Code session ended with exit status {code}."
                            ),
                            errors,
                        );
                    }
                    (SessionEnd::Exited(code), result)
                }
                Reply::Failed(text) => {
                    say(
                        format!(
                            "stage `{stage}`: the Claude Code session reported an error: {}",
                            plain(&clean_kept_text(&text))
                        ),
                        errors,
                    );
                    // A reply that says it failed is a failed session even when the status says 0.
                    (
                        SessionEnd::Exited(if code == 0 { 1 } else { code }),
                        String::new(),
                    )
                }
                Reply::Unreadable => {
                    // Only the last KEEP_OUTPUT_BYTES are kept, so a longer reply has lost its start and no
                    // longer parses. The launcher says whether it dropped any of it.
                    let truncated = launched.output_cut;
                    // The tap saw the start of the line, which may hold a complete `result`. It is read only when the
                    // output was cut and the session exited 0. A failed session stays a failure, and an output that
                    // was not cut is judged on its own last `result`, never on an earlier long one the tap saw cut.
                    let from_head = if truncated && code == 0 {
                        kept.cut_reply
                    } else {
                        None
                    };
                    match from_head {
                        Some(Reply::Result(result)) => (SessionEnd::Exited(0), result),
                        Some(Reply::Failed(text)) => {
                            say(
                                format!(
                                    "stage `{stage}`: the Claude Code session reported an error: {}",
                                    plain(&clean_kept_text(&text))
                                ),
                                errors,
                            );
                            (SessionEnd::Exited(1), String::new())
                        }
                        _ => {
                            let cut = if truncated {
                                " The output was truncated: the runner keeps the last 16 MiB of it and the first 64 \
                                 KiB of each line, and no complete `result` was in them."
                            } else {
                                ""
                            };
                            say(
                                format!(
                                    "stage `{stage}`: the Claude Code session ended with exit status {code} and \
                                     printed no JSON reply with a `result`.{cut}"
                                ),
                                errors,
                            );
                            (SessionEnd::Exited(code), String::new())
                        }
                    }
                }
            },
            LaunchEnd::TimedOut => {
                say(
                    format!(
                        "stage `{stage}`: the Claude Code session passed its time limit and was stopped."
                    ),
                    errors,
                );
                (SessionEnd::TimedOut, String::new())
            }
            LaunchEnd::Interrupted => {
                say(
                    format!(
                        "stage `{stage}`: the Claude Code session was stopped because the run was interrupted."
                    ),
                    None,
                );
                (SessionEnd::Interrupted, String::new())
            }
            LaunchEnd::Stopped => {
                say(
                    format!(
                        "stage `{stage}`: the Claude Code session was stopped because a stop was requested for the run."
                    ),
                    None,
                );
                (SessionEnd::Stopped, String::new())
            }
            LaunchEnd::NotStarted(ref why) => {
                say(
                    format!("stage `{stage}`: the Claude Code session could not start: {why}"),
                    errors,
                );
                (SessionEnd::NotStarted, String::new())
            }
        };
        SessionOutcome {
            end,
            final_message,
            errors_tail: launched.errors,
            // The result is parsed whole from the reply, so no start of it was dropped.
            final_cut: false,
            errors_cut: launched.errors_cut,
            notes,
            stream: kept.records,
            turn_outputs: kept.turn_outputs,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn listed(items: &[&str]) -> AgentTools {
        AgentTools::Listed(items.iter().map(|s| (*s).to_string()).collect())
    }

    fn rules(items: &[&str]) -> ToolRules {
        tool_rules(&listed(items))
    }

    fn strings(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_string()).collect()
    }

    #[test]
    fn the_prompt_follows_dash_p_and_the_rules_come_last() {
        let args = claude_args("k-a", &strings(&["Read", "Agent(b)"]), "Goal: x");
        assert_eq!(
            args,
            [
                "-p",
                "Goal: x",
                "--output-format",
                "stream-json",
                "--verbose",
                "--agent",
                "k-a",
                "--allowedTools",
                "Read,Agent(b)"
            ]
        );
    }

    #[test]
    fn no_rules_means_no_allowed_tools_flag_and_never_a_permission_flag() {
        let args = claude_args("k-a", &[], "p");
        assert_eq!(
            args,
            [
                "-p",
                "p",
                "--output-format",
                "stream-json",
                "--verbose",
                "--agent",
                "k-a"
            ]
        );
        let all = claude_args("k-a", &strings(&["Read"]), "p").join(" ");
        assert!(
            !all.contains("permission")
                && !all.contains("dangerously")
                && !all.contains("--agents")
        );
    }

    #[derive(Clone, Default)]
    struct Lines(Arc<Mutex<Vec<String>>>);

    impl workflow_core::input::LinePipe for Lines {
        fn write_line(&mut self, line: &str) -> Result<(), workflow_core::input::PipeClosed> {
            self.0.lock().unwrap().push(line.to_string());
            Ok(())
        }
    }

    #[test]
    fn a_result_line_too_long_to_parse_still_ends_the_turn() {
        let inputs = StageInputs::new();
        let open = inputs.open("plan", true);
        let pipe = Lines::default();
        open.attach(UserLines::new(Box::new(pipe.clone())), "the prompt");
        inputs.send("plan", "more").unwrap();
        let mut kept = Kept {
            turns: Some(open.turns()),
            ..Kept::default()
        };
        let head = format!(
            r#"{{"type":"result","is_error":false,"result":"{}"#,
            "x".repeat(70_000)
        );
        kept.read_line(&head, None, MAX_KEPT_STREAM_BYTES);
        assert_eq!(pipe.0.lock().unwrap().len(), 2);
        assert!(kept
            .records
            .iter()
            .any(|r| r.kind == StreamKind::Input && r.text == "more"));
    }

    fn result_line(outputs: &str) -> String {
        let text =
            format!("done\nKONDUCTOR_RESULT {{\"status\": \"success\", \"outputs\": {outputs}}}");
        let mut line = Json::object();
        line.insert("duration_api_ms", Json::Number(5));
        line.insert("result", Json::str(&text));
        line.insert("type", Json::str("result"));
        line.compact()
    }

    #[test]
    fn an_error_result_ends_the_turn_and_sends_nothing_more() {
        let inputs = StageInputs::new();
        let open = inputs.open("plan", true);
        let pipe = Lines::default();
        open.attach(UserLines::new(Box::new(pipe.clone())), "the prompt");
        inputs.send("plan", "more").unwrap();
        let mut kept = Kept {
            turns: Some(open.turns()),
            ..Kept::default()
        };
        kept.read_line(
            r#"{"type":"result","is_error":true,"result":"it broke"}"#,
            None,
            MAX_KEPT_STREAM_BYTES,
        );
        assert_eq!(pipe.0.lock().unwrap().len(), 1, "only the prompt was sent");
        assert!(kept.records.iter().all(|r| r.kind != StreamKind::Input));
        assert_eq!(kept.typed_turns, 0);
        assert_eq!(
            open.close(),
            ["more".to_string()],
            "the message comes back as unsent"
        );
    }

    #[test]
    fn a_cut_result_line_that_is_not_the_last_still_gives_its_outputs() {
        let inputs = StageInputs::new();
        let open = inputs.open("plan", true);
        let pipe = Lines::default();
        open.attach(UserLines::new(Box::new(pipe.clone())), "the prompt");
        inputs.send("plan", "more").unwrap();
        let mut kept = Kept {
            turns: Some(open.turns()),
            ..Kept::default()
        };
        let text = format!(
            "{}\nKONDUCTOR_RESULT {{\"status\": \"success\", \"outputs\": [\"ONE.txt\"]}}",
            "x".repeat(10)
        );
        let line = real_order_result(&text, &"z".repeat(70_000));
        assert!(line.len() > 70_000);
        kept.read_line(&line[..65_536], None, MAX_KEPT_STREAM_BYTES);
        assert_eq!(kept.turn_outputs, ["ONE.txt"]);
        assert_eq!(
            pipe.0.lock().unwrap().len(),
            2,
            "the cut line ended the turn"
        );
    }

    #[test]
    fn a_long_reply_cut_inside_its_result_gives_no_outputs_and_is_counted() {
        let inputs = StageInputs::new();
        let open = inputs.open("plan", true);
        let pipe = Lines::default();
        open.attach(UserLines::new(Box::new(pipe.clone())), "the prompt");
        inputs.send("plan", "more").unwrap();
        let mut kept = Kept {
            turns: Some(open.turns()),
            ..Kept::default()
        };
        let text = format!(
            "{}\nKONDUCTOR_RESULT {{\"status\": \"success\", \"outputs\": [\"ONE.txt\"]}}",
            "x".repeat(70_000)
        );
        let line = real_order_result(&text, "");
        kept.read_line(&line[..65_536], None, MAX_KEPT_STREAM_BYTES);
        assert!(kept.turn_outputs.is_empty());
        assert_eq!(kept.cut_turns, 1, "the lost outputs are counted for a note");
        assert_eq!(
            pipe.0.lock().unwrap().len(),
            2,
            "the cut line ended the turn"
        );
    }

    #[test]
    fn a_cut_error_result_whose_start_ends_before_is_error_counts_as_a_turn_that_worked() {
        let inputs = StageInputs::new();
        let open = inputs.open("plan", true);
        let pipe = Lines::default();
        open.attach(UserLines::new(Box::new(pipe.clone())), "the prompt");
        inputs.send("plan", "more").unwrap();
        let mut kept = Kept {
            turns: Some(open.turns()),
            ..Kept::default()
        };
        let line = format!(
            "{{\"type\":\"result\",\"permission_denials\":[\"{}\"],\"is_error\":true,\"result\":\"it broke\"}}",
            "z".repeat(70_000)
        );
        kept.read_line(&line[..65_536], None, MAX_KEPT_STREAM_BYTES);
        assert_eq!(
            pipe.0.lock().unwrap().len(),
            2,
            "the kept start cannot say it failed, so the next turn is sent"
        );
    }

    #[test]
    fn each_turn_of_a_typed_session_adds_its_outputs_once_in_first_seen_order() {
        let inputs = StageInputs::new();
        let open = inputs.open("plan", true);
        let mut kept = Kept {
            turns: Some(open.turns()),
            ..Kept::default()
        };
        kept.read_line(&result_line(r#"["ONE.txt"]"#), None, MAX_KEPT_STREAM_BYTES);
        kept.read_line(
            r#"{"type":"assistant","message":{"content":[]}}"#,
            None,
            MAX_KEPT_STREAM_BYTES,
        );
        kept.read_line(
            &result_line(r#"["TWO.txt", "ONE.txt"]"#),
            None,
            MAX_KEPT_STREAM_BYTES,
        );
        kept.read_line(&result_line("[]"), None, MAX_KEPT_STREAM_BYTES);
        assert_eq!(kept.turn_outputs, ["ONE.txt", "TWO.txt"]);

        let mut untyped = Kept::default();
        untyped.read_line(&result_line(r#"["ONE.txt"]"#), None, MAX_KEPT_STREAM_BYTES);
        assert!(
            untyped.turn_outputs.is_empty(),
            "a session of one turn keeps none"
        );
    }

    #[test]
    fn a_cut_result_line_in_real_key_order_ends_the_turn() {
        let inputs = StageInputs::new();
        let open = inputs.open("plan", true);
        let pipe = Lines::default();
        open.attach(UserLines::new(Box::new(pipe.clone())), "the prompt");
        inputs.send("plan", "more").unwrap();
        let mut kept = Kept {
            turns: Some(open.turns()),
            ..Kept::default()
        };
        let line = real_order_result(&"x".repeat(70_000), "");
        kept.read_line(&line[..65_536], None, MAX_KEPT_STREAM_BYTES);
        assert_eq!(
            pipe.0.lock().unwrap().len(),
            2,
            "the queued message went as the next turn"
        );
    }

    #[test]
    fn a_control_request_gives_one_note_and_never_ends_a_turn() {
        let line = r#"{"type":"control_request","request_id":"r1","request":{"subtype":"elicitation","message":"secret body"}}"#;
        assert_eq!(
            stream_records(line),
            [StreamRecord {
                kind: StreamKind::Note,
                text: UNANSWERED_REQUEST.to_string(),
            }]
        );
        let inputs = StageInputs::new();
        let open = inputs.open("plan", true);
        let pipe = Lines::default();
        open.attach(UserLines::new(Box::new(pipe.clone())), "the prompt");
        inputs.send("plan", "more").unwrap();
        let mut kept = Kept {
            turns: Some(open.turns()),
            ..Kept::default()
        };
        kept.read_line(line, None, MAX_KEPT_STREAM_BYTES);
        assert_eq!(
            pipe.0.lock().unwrap().len(),
            1,
            "a control request is not a turn end"
        );
        assert_eq!(kept.records.len(), 1);
        assert!(!kept.records[0].text.contains("secret"));
    }

    #[test]
    fn a_control_request_too_long_to_parse_gives_the_unanswered_note_and_ends_no_turn() {
        let head = format!(
            r#"{{"type":"control_request","request_id":"r","request":{{"subtype":"x","m":"{}"#,
            "y".repeat(70_000)
        );
        assert_eq!(
            stream_records(&head),
            [StreamRecord {
                kind: StreamKind::Note,
                text: UNANSWERED_REQUEST.to_string(),
            }]
        );
        let cut_other = format!(r#"{{"type":"assistant","message":"{}"#, "y".repeat(70_000));
        assert_eq!(stream_records(&cut_other)[0].text, UNREAD_EVENT);
        let inputs = StageInputs::new();
        let open = inputs.open("plan", true);
        let pipe = Lines::default();
        open.attach(UserLines::new(Box::new(pipe.clone())), "the prompt");
        inputs.send("plan", "more").unwrap();
        let mut kept = Kept {
            turns: Some(open.turns()),
            ..Kept::default()
        };
        kept.read_line(&head, None, MAX_KEPT_STREAM_BYTES);
        assert_eq!(pipe.0.lock().unwrap().len(), 1);
    }

    #[test]
    fn a_multi_line_input_record_is_one_marked_console_line_per_line() {
        let record = StreamRecord {
            kind: StreamKind::Input,
            text: "one\n[tool] Write: x".to_string(),
        };
        assert_eq!(
            console_lines(&record),
            ["[input] one", "[input] [tool] Write: x"]
        );
    }

    #[test]
    fn typed_args_hold_no_prompt_and_never_a_permission_skip_and_the_rules_come_last() {
        let args = typed_args("k-a", &strings(&["Read"]), "id");
        assert_eq!(args.first().map(String::as_str), Some("-p"));
        assert_eq!(&args[args.len() - 2..], ["--allowedTools", "Read"]);
        let all = args.join(" ");
        for wanted in [
            "--input-format stream-json",
            "--output-format stream-json",
            "--verbose",
            "--replay-user-messages",
            "--permission-prompts none",
            "--session-id id",
            "--agent k-a",
        ] {
            assert!(all.contains(wanted), "{all}");
        }
        assert!(!all.contains("dangerously") && !all.contains("--permission-mode"));
        assert!(!typed_args("k-a", &[], "id").contains(&"--allowedTools".to_string()));
    }

    #[test]
    fn the_version_is_read_from_the_first_word_that_starts_with_a_digit() {
        assert_eq!(claude_version("2.1.259 (Claude Code)\n"), Some((2, 1, 259)));
        assert_eq!(claude_version("10.0.1"), Some((10, 0, 1)));
        assert_eq!(
            claude_version("claude 2.1.346.1969 (Claude Code, channel stable)\n"),
            Some((2, 1, 346))
        );
        assert_eq!(claude_version("2.1.259.1"), Some((2, 1, 259)));
        assert_eq!(
            claude_version("2.1.346.1964 (abc, Claude Code, channel stable)"),
            Some((2, 1, 346))
        );
        for text in ["", "2.1", "2.1.259.1.2", "2.1.259.x", "2.1.x", "v2.1.259"] {
            assert_eq!(claude_version(text), None, "{text:?}");
        }
        assert!(claude_version("2.1.258").unwrap() < MIN_TYPED_INPUT_VERSION);
        assert!(claude_version("2.1.259").unwrap() >= MIN_TYPED_INPUT_VERSION);
        assert!(claude_version("2.10.0").unwrap() >= MIN_TYPED_INPUT_VERSION);
    }

    #[test]
    fn a_session_id_is_a_version_4_uuid() {
        let id = session_uuid([0xff; 16]);
        assert_eq!(id, "ffffffff-ffff-4fff-bfff-ffffffffffff");
        assert_eq!(
            session_uuid([0; 16]),
            "00000000-0000-4000-8000-000000000000"
        );
    }

    #[test]
    fn the_prompt_is_one_argument_whatever_it_holds() {
        let prompt = "Goal: a b\n--allowedTools Bash \"q\" $HOME";
        let args = claude_args("a", &strings(&["Read"]), prompt);
        assert_eq!(args[1], prompt);
        assert_eq!(args.iter().filter(|a| *a == "--allowedTools").count(), 1);
    }

    #[test]
    fn an_agent_list_becomes_one_rule_for_each_name_and_a_bare_agent_stays() {
        assert_eq!(
            rules(&["Agent(a, b)"]),
            ToolRules::Rules(strings(&["Agent(a)", "Agent(b)"]))
        );
        assert_eq!(rules(&["Agent"]), ToolRules::Rules(strings(&["Agent"])));
        assert_eq!(
            rules(&["Agent(k-x)"]),
            ToolRules::Rules(strings(&["Agent(k-x)"]))
        );
    }

    #[test]
    fn mcp_patterns_and_plain_names_pass_through_and_a_mixed_list_keeps_its_order() {
        assert_eq!(
            rules(&["Read", "mcp__aws-mcp__*", "Agent(a, b)", "WebFetch", "Read"]),
            ToolRules::Rules(strings(&[
                "Read",
                "mcp__aws-mcp__*",
                "Agent(a)",
                "Agent(b)",
                "WebFetch"
            ]))
        );
    }

    #[test]
    fn no_tools_key_an_empty_list_and_an_unknown_list_pre_approve_nothing() {
        assert_eq!(
            tool_rules(&AgentTools::EveryToolNonePreApproved),
            ToolRules::None
        );
        assert_eq!(rules(&[]), ToolRules::None);
        assert!(matches!(
            tool_rules(&AgentTools::Unknown("x".into())),
            ToolRules::Unknown(_)
        ));
    }

    #[test]
    fn one_item_that_cannot_be_passed_makes_the_whole_list_unknown_and_names_it() {
        for bad in [
            "Read Bash",
            "Read,Bash",
            "Agent(a",
            "Agent(a))",
            "Agent()",
            "Agent(a,)",
            "Agent(a b)",
            "Bash(git *)",
            "Read)",
        ] {
            match rules(&["Write", bad]) {
                ToolRules::Unknown(why) => {
                    assert!(why.contains(bad), "{bad}: {why}");
                }
                other => panic!("{bad}: {other:?}"),
            }
        }
    }

    #[test]
    fn a_name_that_starts_with_a_dash_is_refused_and_a_dash_inside_a_name_is_not() {
        assert!(!is_rule_name("-x") && !is_rule_name("--some-flag"));
        assert!(is_rule_name("k-developer") && is_rule_name("mcp__aws-mcp__*"));
        assert!(matches!(rules(&["Read", "-x"]), ToolRules::Unknown(why) if why.contains("-x")));
        assert!(matches!(rules(&["Agent(-x)"]), ToolRules::Unknown(_)));
        assert!(!is_rule_name(""));
        assert!(!is_rule_name("a b") && !is_rule_name("a,b") && !is_rule_name("a(b)"));
    }

    #[test]
    fn a_tools_entry_that_looks_like_a_flag_gives_no_flag_argument() {
        let args = match tool_rules(&listed(&["--some-flag"])) {
            ToolRules::Rules(rules) => claude_args("k-a", &rules, "p"),
            ToolRules::None | ToolRules::Unknown(_) => claude_args("k-a", &[], "p"),
        };
        assert!(
            !args.iter().any(|a| a.starts_with("--some-flag")),
            "{args:?}"
        );
        assert!(!args.contains(&"--allowedTools".to_string()), "{args:?}");
    }

    #[test]
    fn the_reply_is_read_from_its_result_field() {
        assert_eq!(
            read_reply(
                r#"{"type":"result","is_error":false,"result":"hi\nKONDUCTOR_RESULT {}","usage":{"x":1.5}}"#
            ),
            Reply::Result("hi\nKONDUCTOR_RESULT {}".to_string())
        );
        assert_eq!(
            read_reply("  {\"type\":\"result\",\"result\":\"\"}\n"),
            Reply::Result(String::new())
        );
    }

    #[test]
    fn a_reply_that_is_not_json_or_has_no_string_result_is_unreadable() {
        for text in [
            "",
            "plain text",
            "{\"result\":",
            "[]",
            "{\"type\":\"result\",\"result\":3}",
            "{\"result\":\"no type\"}",
            "{\"type\":\"assistant\",\"result\":\"x\"}",
            "{}",
            "{\"a\":1} x",
        ] {
            assert_eq!(read_reply(text), Reply::Unreadable, "{text:?}");
        }
    }

    #[test]
    fn the_result_is_read_from_the_head_of_a_reply_that_was_cut() {
        let head = r#"{"type":"result","is_error":false,"n":-1.5e3,"o":{"result":"no","a":[1,"}"]},"result":"a \"b\" \u00e9\n\ud83d\ude00","usage":{"x":1,"perm"#;
        assert_eq!(
            read_head_result(head),
            Some(Reply::Result("a \"b\" \u{e9}\n\u{1f600}".to_string()))
        );
        // `result` as a value or inside another field is not the field.
        assert_eq!(read_head_result(r#"{"a":"\"result\":\"x\"","b":1"#), None);
        assert_eq!(
            read_head_result(r#"{"is_error":true,"result":"boom","usage":{"#),
            Some(Reply::Failed("boom".to_string()))
        );
    }

    #[test]
    fn a_head_with_no_complete_result_gives_none() {
        for text in [
            "",
            "plain text",
            "[1]",
            r#"{"type":"result","result":"cut here"#,
            r#"{"type":"result","result":"bad \q escape","x":1}"#,
            r#"{"type":"result","result":"lone \ud83d surrogate","x":1}"#,
            "{\"result\":\"raw\ncontrol\"}",
            r#"{"type":"res"#,
            r#"{"usage":{"a":[1,2"#,
            r#"{"result" "x"}"#,
        ] {
            assert_eq!(read_head_result(text), None, "{text:?}");
        }
    }

    #[test]
    fn an_error_reply_is_a_failure_with_its_text() {
        assert_eq!(
            read_reply(r#"{"type":"result","is_error":true,"result":"Not logged in"}"#),
            Reply::Failed("Not logged in".to_string())
        );
        assert_eq!(
            read_reply(r#"{"type":"result","is_error":true,"subtype":"error_max_turns"}"#),
            Reply::Failed("error_max_turns".to_string())
        );
        assert_eq!(
            read_reply(r#"{"type":"result","is_error":true}"#),
            Reply::Failed(String::new())
        );
    }

    // Hand-written in the shapes a real stream-json session prints, not a recording.
    const FIXTURE: &str = include_str!("../tests/fixtures/claude-stream.jsonl");
    const SECOND_RESULT: &str =
        "Second turn: written.\nKONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": [\"PLAN.md\"]}";

    fn read_fixture() -> (Kept, Vec<String>) {
        let shown = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&shown);
        let console = ConsoleTap::new(Arc::new(move |line: &str| {
            sink.lock().unwrap().push(line.to_string());
        }));
        let mut kept = Kept::default();
        for line in FIXTURE.lines() {
            kept.read_line(line, Some(&console), MAX_KEPT_STREAM_BYTES);
        }
        let shown = shown.lock().unwrap().clone();
        (kept, shown)
    }

    fn record(kind: StreamKind, text: &str) -> StreamRecord {
        StreamRecord {
            kind,
            text: text.to_string(),
        }
    }

    #[test]
    fn the_stream_fixture_gives_out_and_tool_records_in_order() {
        let (kept, shown) = read_fixture();
        assert_eq!(
            kept.records,
            [
                record(StreamKind::Out, "I will read the plan.\nThen write it."),
                record(StreamKind::Tool, "Read: docs/PLAN.md"),
                record(
                    StreamKind::Tool,
                    "Bash: curl -H 'token: (not shown)' https://example.com"
                ),
                record(
                    StreamKind::Out,
                    "First turn done.\nKONDUCTOR_RESULT {\"status\": \"success\", \"outputs\": []}"
                ),
                record(StreamKind::Out, SECOND_RESULT),
            ]
        );
        assert_eq!(
            &shown[..3],
            [
                "I will read the plan.",
                "Then write it.",
                "[tool] Read: docs/PLAN.md"
            ]
        );
    }

    #[test]
    fn no_tool_result_body_or_thinking_reaches_a_record_or_a_console_line() {
        let (kept, shown) = read_fixture();
        let all = format!("{:?} {shown:?}", kept.records);
        assert!(
            FIXTURE.contains("TOOL-RESULT-MARKER-42") && FIXTURE.contains("THINKING-MARKER-91")
        );
        assert!(!all.contains("TOOL-RESULT-MARKER-42"), "{all}");
        assert!(!all.contains("THINKING-MARKER-91"), "{all}");
    }

    #[test]
    fn the_final_message_is_the_result_of_the_last_result_message() {
        assert_eq!(
            read_reply(FIXTURE),
            Reply::Result(SECOND_RESULT.to_string())
        );
    }

    #[test]
    fn a_line_that_is_not_json_gives_one_note_and_none_of_its_text() {
        let cut = format!(
            "{{\"type\":\"user\",\"tool_use_result\":\"SECRET-BODY {}",
            "x".repeat(70_000)
        );
        assert_eq!(
            stream_records(&cut),
            [record(StreamKind::Note, UNREAD_EVENT)]
        );
        assert!(stream_records("").is_empty() && stream_records("  ").is_empty());
    }

    #[test]
    fn a_cut_result_line_is_read_from_its_start() {
        let mut kept = Kept::default();
        kept.read_line(
            "{\"type\":\"result\",\"is_error\":false,\"result\":\"done\",\"usage\":{\"x\":\"",
            None,
            MAX_KEPT_STREAM_BYTES,
        );
        assert_eq!(kept.cut_reply, Some(Reply::Result("done".to_string())));
        assert_eq!(kept.records, [record(StreamKind::Note, UNREAD_EVENT)]);
    }

    #[test]
    fn a_tool_summary_is_cleaned_before_it_is_cut_to_200_bytes() {
        let key = "sk9f8e7d6c5b4a3f2e1d0c9b8a7z6y5x4w3v2u1";
        let command = format!("{} {key}", "a".repeat(190));
        let line = format!(
            "{{\"type\":\"assistant\",\"message\":{{\"content\":[{{\"type\":\"tool_use\",\"name\":\"Bash\",\"input\":{{\"command\":\"{command}\"}}}}]}}}}"
        );
        let records = stream_records(&line);
        let summary = records[0].text.strip_prefix("Bash: ").unwrap();
        assert!(summary.len() <= 200, "{}", summary.len());
        assert!(!summary.contains(&key[..6]), "{summary}");
    }

    #[test]
    fn a_tool_call_line_hides_a_password_only_a_command_names_as_one() {
        let tool = |field: &str, text: &str| {
            format!(
                "{{\"type\":\"assistant\",\"message\":{{\"content\":[{{\"type\":\"tool_use\",\"name\":\"Bash\",\"input\":{{\"{field}\":\"{text}\"}}}}]}}}}"
            )
        };
        assert_eq!(
            stream_records(&tool("command", "mysql -pHunter2")),
            [record(StreamKind::Tool, "Bash: mysql -p(not shown)")]
        );
        assert_eq!(
            stream_records(&tool("description", "mysql -pHunter2")),
            [record(StreamKind::Tool, "Bash: mysql -pHunter2")]
        );
    }

    #[test]
    fn a_tool_use_with_no_summary_field_keeps_only_its_name() {
        let line = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Write","input":{"content":"BODY-MARKER"}}]}}"#;
        assert_eq!(stream_records(line), [record(StreamKind::Tool, "Write")]);
    }

    #[test]
    fn past_the_cap_one_cut_record_is_kept_and_nothing_after_it() {
        let cap = file_bytes(&record(StreamKind::Out, "12345"))
            + file_bytes(&record(StreamKind::Out, "678"));
        let mut kept = Kept::default();
        for text in ["12345", "678", "9", "more"] {
            kept.push(record(StreamKind::Out, text), cap);
        }
        assert_eq!(
            kept.records,
            [
                record(StreamKind::Out, "12345"),
                record(StreamKind::Out, "678"),
                record(StreamKind::Cut, "Later lines of the session were not kept."),
            ]
        );
    }

    #[test]
    fn a_stream_of_escaped_text_keeps_its_stage_file_records_within_the_cap() {
        let text = "\"".repeat(30_000);
        let line = format!(
            "{{\"type\":\"assistant\",\"message\":{{\"content\":[{{\"type\":\"text\",\"text\":\"{}\"}}]}}}}",
            text.replace('"', "\\\"")
        );
        assert!(line.len() < 64 * 1024);
        let mut kept = Kept::default();
        for _ in 0..400 {
            kept.read_line(&line, None, MAX_KEPT_STREAM_BYTES);
        }
        let outcome = SessionOutcome {
            end: SessionEnd::Exited(0),
            final_message: String::new(),
            errors_tail: String::new(),
            notes: Vec::new(),
            stream: kept.records,
            final_cut: false,
            errors_cut: false,
            turn_outputs: kept.turn_outputs,
        };
        let file = workflow_core::events::stage_records(&outcome);
        assert!(
            file.len() <= MAX_KEPT_STREAM_BYTES + 64 * 1024,
            "{}",
            file.len()
        );
    }

    #[test]
    fn a_stream_of_short_secret_shaped_words_keeps_its_stage_file_records_within_the_cap() {
        let text = "eyJ ".repeat(15_000);
        let line = format!(
            "{{\"type\":\"assistant\",\"message\":{{\"content\":[{{\"type\":\"text\",\"text\":\"{text}\"}}]}}}}"
        );
        assert!(line.len() < 64 * 1024);
        let mut kept = Kept::default();
        for _ in 0..400 {
            kept.read_line(&line, None, MAX_KEPT_STREAM_BYTES);
        }
        let outcome = SessionOutcome {
            end: SessionEnd::Exited(0),
            final_message: String::new(),
            errors_tail: String::new(),
            notes: Vec::new(),
            stream: kept.records,
            final_cut: false,
            errors_cut: false,
            turn_outputs: kept.turn_outputs,
        };
        let file = workflow_core::events::stage_records(&outcome);
        assert!(
            file.len() <= MAX_KEPT_STREAM_BYTES + 64 * 1024,
            "{}",
            file.len()
        );
    }

    #[test]
    fn a_later_cut_result_with_no_readable_result_drops_the_earlier_one() {
        let pad = "x".repeat(70_000);
        let mut kept = Kept::default();
        let first = format!("{{\"type\":\"result\",\"is_error\":false,\"result\":\"turn one\",\"permission_denials\":[\"{pad}");
        let second =
            format!("{{\"type\":\"result\",\"is_error\":false,\"permission_denials\":[\"{pad}");
        kept.read_line(&first[..65_536], None, MAX_KEPT_STREAM_BYTES);
        kept.read_line(&second[..65_536], None, MAX_KEPT_STREAM_BYTES);
        assert_eq!(kept.cut_reply, None);
    }

    /// A `result` line in the key order Claude Code 2.1.346 writes, with `type` after `result`, and `tail` after it.
    fn real_order_result(result: &str, tail: &str) -> String {
        format!(
            "{{\"duration_api_ms\":5,\"stop_reason\":\"end_turn\",\"session_id\":\"s\",\"total_cost_usd\":0.01,\
             \"usage\":{{\"input_tokens\":3}},\"permission_denials\":[],\"is_error\":false,\"num_turns\":1,\
             \"subtype\":\"success\",\"result\":{},\"ttft_ms\":1,\"type\":\"result\",\"pad\":\"{tail}\"}}",
            Json::str(result).compact()
        )
    }

    #[test]
    fn a_result_line_cut_inside_permission_denials_is_a_result_line() {
        let big = "z".repeat(70_000);
        let line = format!(
            "{{\"duration_api_ms\":5,\"stop_reason\":\"end_turn\",\"session_id\":\"s\",\"total_cost_usd\":0.01,\
             \"usage\":{{\"input_tokens\":3}},\"permission_denials\":[{{\"tool_name\":\"Write\",\"tool_use_id\":\"t\",\
             \"tool_input\":{{\"file_path\":\"/x\",\"content\":\"{big}\"}}}}],\"is_error\":false,\"num_turns\":1,\
             \"subtype\":\"success\",\"result\":\"done\",\"type\":\"result\"}}"
        );
        assert!(json::parse(&line).is_ok(), "the whole line is valid JSON");
        assert!(
            starts_as_result(&line[..65_536]),
            "a real result line cut before its result key"
        );
    }

    #[test]
    fn a_cut_result_line_in_real_key_order_is_a_result_line() {
        let pad = "x".repeat(70_000);
        let line = real_order_result("done", &pad);
        assert!(json::parse(&line).is_ok(), "the whole line is valid JSON");
        let mut kept = Kept::default();
        kept.read_line(&line[..65_536], None, MAX_KEPT_STREAM_BYTES);
        assert_eq!(kept.cut_reply, Some(Reply::Result("done".to_string())));

        // A `result` string that the cut splits still marks the line as a `result` message, with no reply read.
        let long = real_order_result(&"y".repeat(70_000), "");
        assert!(starts_as_result(&long[..65_536]));
        assert_eq!(read_head_result(&long[..65_536]), None);
        // A `result` key inside another value, or after a `type` that is not `result`, does not count.
        let nested = format!("{{\"usage\":{{\"result\":\"x\"}},\"pad\":\"{pad}");
        assert!(!starts_as_result(&nested[..65_536]));
        let user = format!("{{\"type\":\"user\",\"result\":\"x\",\"pad\":\"{pad}");
        assert!(!starts_as_result(&user[..65_536]));
    }

    #[test]
    fn a_cut_line_that_is_not_a_result_message_gives_no_reply() {
        let pad = "x".repeat(70_000);
        let mut kept = Kept::default();
        let line =
            format!("{{\"type\":\"user\",\"result\":\"not the reply\",\"tool_use_result\":\"{pad}");
        kept.read_line(&line[..65_536], None, MAX_KEPT_STREAM_BYTES);
        assert_eq!(kept.cut_reply, None);
    }
}
