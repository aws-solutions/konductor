// SPDX-License-Identifier: Apache-2.0
//! Character-level rules: names, versions, paths and the shape of a file's bytes.

use crate::limits::MAX_FILE_BYTES;

/// Stage names that the canvas uses as graph markers.
pub const RESERVED_STAGE_NAMES: [&str; 4] = ["start", "end", "run", "halt"];

/// A set of ASCII characters, as inclusive ranges. A single character is a range of one.
type Class = &'static [(u8, u8)];

const LOWER: (u8, u8) = (b'a', b'z');
const DIGIT: (u8, u8) = (b'0', b'9');

/// One kind of name: the characters its first and later positions take, its length, and the sentence that a message
/// uses for it. The pattern sent to a client and the check that [`NameRule::matches`] makes both come from these
/// fields, so they cannot disagree.
#[derive(Debug, Clone, Copy)]
pub struct NameRule {
    first: Class,
    rest: Class,
    /// The most characters a name holds, the first one included.
    pub max_chars: usize,
    /// The text of the rule, for messages.
    pub rule: &'static str,
}

impl NameRule {
    /// The rule as a regular expression that the whole value matches, such as `^[a-z0-9][a-z0-9-]{0,63}$`.
    pub fn pattern(&self) -> String {
        format!(
            "^[{}][{}]{{0,{}}}$",
            class_text(self.first),
            class_text(self.rest),
            self.max_chars - 1
        )
    }

    /// Whether the whole text is a name of this kind. Every allowed character is ASCII, so a byte is a character.
    pub fn matches(&self, text: &str) -> bool {
        let bytes = text.as_bytes();
        match bytes.split_first() {
            Some((first, rest)) => {
                bytes.len() <= self.max_chars
                    && in_class(self.first, *first)
                    && rest.iter().all(|b| in_class(self.rest, *b))
            }
            None => false,
        }
    }
}

fn in_class(class: Class, byte: u8) -> bool {
    class
        .iter()
        .any(|&(low, high)| (low..=high).contains(&byte))
}

fn class_text(class: Class) -> String {
    let mut text = String::new();
    for &(low, high) in class {
        text.push(low as char);
        if low != high {
            text.push('-');
            text.push(high as char);
        }
    }
    text
}

/// A workflow name, a stage name, a check id or an agent id.
pub const NAME: NameRule = NameRule {
    first: &[LOWER, DIGIT],
    rest: &[LOWER, DIGIT, (b'-', b'-')],
    max_chars: 64,
    rule: "must use lower-case letters, digits and hyphens, start with a letter or digit, and have at most 64 characters",
};

/// An output name. It starts with a letter so that a reference can name it and `{1.5}` stays literal text.
pub const OUTPUT_NAME: NameRule = NameRule {
    first: &[LOWER],
    rest: &[LOWER, DIGIT, (b'-', b'-')],
    max_chars: 64,
    rule: "must use lower-case letters, digits and hyphens, start with a letter, and have at most 64 characters",
};

/// A param name. It allows `_`, so `diff_input` and `pr_url` fit.
pub const PARAM_NAME: NameRule = NameRule {
    first: &[LOWER],
    rest: &[LOWER, DIGIT, (b'_', b'_')],
    max_chars: 64,
    rule: "must use lower-case letters, digits and underscores, start with a letter, and have at most 64 characters",
};

/// The text of the [`NAME`] rule, for messages.
pub const NAME_RULE: &str = NAME.rule;

/// `^[a-z0-9][a-z0-9-]{0,63}$`: workflow names, stage names, check ids and agent ids.
pub fn is_name(text: &str) -> bool {
    NAME.matches(text)
}

/// `^[a-z][a-z0-9-]{0,63}$`: the name of a stage output.
pub fn is_output_name(text: &str) -> bool {
    OUTPUT_NAME.matches(text)
}

/// `^[a-z][a-z0-9_]{0,63}$`: the name of a param.
pub fn is_param_name(text: &str) -> bool {
    PARAM_NAME.matches(text)
}

/// A stage name that is not one of the canvas markers.
pub fn is_reserved_stage_name(text: &str) -> bool {
    RESERVED_STAGE_NAMES.contains(&text)
}

/// Semantic version core, `X.Y.Z`. Each part is a number with no leading zero. A pre-release or build part is not
/// accepted.
pub fn is_semver(text: &str) -> bool {
    let parts: Vec<&str> = text.split('.').collect();
    parts.len() == 3
        && parts.iter().all(|part| {
            !part.is_empty()
                && part.bytes().all(|b| b.is_ascii_digit())
                && (part.len() == 1 || !part.starts_with('0'))
        })
}

/// Why a path breaks the path rules.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PathProblem {
    Empty,
    Absolute,
    Backslash,
    ParentSegment,
    /// An empty segment (`a//b`, a trailing `/`) or a `.` segment (`./a`).
    UnnormalizedSegment,
    ControlCharacter,
}

impl PathProblem {
    /// A short phrase for a message, such as "is absolute".
    pub fn reason(self) -> &'static str {
        match self {
            PathProblem::Empty => "is empty",
            PathProblem::Absolute => "is absolute",
            PathProblem::Backslash => "uses a backslash, and a path uses `/`",
            PathProblem::ParentSegment => "has a `..` segment",
            PathProblem::UnnormalizedSegment => "has an empty or `.` segment",
            PathProblem::ControlCharacter => "has a control character",
        }
    }
}

/// The path rule of the contract's `Path`, as a regular expression that the whole value matches. It states what
/// [`path_problem`] checks, so a client can test a value before it saves. `tests/rules.rs` holds both to the vectors in
/// `workflow-canvas/api/corpus/path-vectors.json`, which the stub's pattern is held to as well.
pub const PATH_PATTERN: &str = r"^(?![A-Za-z]:)(?!/)(?:(?!\.{1,2}(?:/|$))[^\\/\x00-\x1f\x7f-\x9f]+)(?:/(?!\.{1,2}(?:/|$))[^\\/\x00-\x1f\x7f-\x9f]+)*$";

/// The most paths the canvas server serves for one stage. A longer list in the run state is cut when it is served, and
/// the result of the stage is not refused for it. `StageOutputs` in `workflow-canvas/api/openapi.yaml` (`maxItems`)
/// holds the same number, so the two stay in step.
pub const MAX_SERVED_OUTPUTS: usize = 256;

/// The most bytes in a path that the canvas server serves for a stage. A longer path in the run state is left out.
/// `StageOutputs` in `workflow-canvas/api/openapi.yaml` (`maxLength` of its items) holds the same number, so the two
/// stay in step.
pub const MAX_SERVED_PATH_BYTES: usize = 1024;

/// The path rules: relative, `/` as the separator, no `..` segment, not absolute.
pub fn path_problem(path: &str) -> Option<PathProblem> {
    if path.is_empty() {
        return Some(PathProblem::Empty);
    }
    if path.chars().any(|c| c.is_control()) {
        return Some(PathProblem::ControlCharacter);
    }
    if path.contains('\\') {
        return Some(PathProblem::Backslash);
    }
    if path.starts_with('/') || has_drive_letter(path) {
        return Some(PathProblem::Absolute);
    }
    if path.split('/').any(|segment| segment == "..") {
        return Some(PathProblem::ParentSegment);
    }
    // An empty segment (`a//b`, a trailing `/`) or a `.` segment (`./a`) is refused too, so a later step never has to
    // normalize a path. The path rule is in workflows-spec.md, under "Rules for every file".
    if path
        .split('/')
        .any(|segment| segment.is_empty() || segment == ".")
    {
        return Some(PathProblem::UnnormalizedSegment);
    }
    None
}

fn has_drive_letter(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

/// The text of a file's bytes, or `None` when the engine treats the file as not there: over the size limit, or not
/// UTF-8.
pub fn decode_file(bytes: Vec<u8>) -> Option<String> {
    if bytes.len() > MAX_FILE_BYTES {
        return None;
    }
    String::from_utf8(bytes).ok()
}

/// Whether a person's text may hold `c`: no character of category Cc other than tab and line feed, and none of category
/// Cf other than U+200C and U+200D (spec: "Typed text"). The list of Cf is that of Unicode 16.
pub fn is_refused_char(c: char) -> bool {
    if c.is_control() {
        return c != '\t' && c != '\n';
    }
    let cp = c as u32;
    matches!(
        cp,
        0x00AD
            | 0x0600..=0x0605
            | 0x061C
            | 0x06DD
            | 0x070F
            | 0x0890..=0x0891
            | 0x08E2
            | 0x180E
            | 0x200B
            | 0x200E..=0x200F
            | 0x202A..=0x202E
            | 0x2060..=0x2064
            | 0x2066..=0x206F
            | 0xFEFF
            | 0xFFF9..=0xFFFB
            | 0x110BD
            | 0x110CD
            | 0x13430..=0x1343F
            | 0x1BCA0..=0x1BCA3
            | 0x1D173..=0x1D17A
            | 0xE0001
            | 0xE0020..=0xE007F
    )
}

/// Whether `c` is of Unicode category Cc or Cf, which a `with` value cannot hold (spec: "Reuse keys"). Unlike typed
/// text, a tab, a line feed, U+200C and U+200D are refused too.
pub fn is_cc_or_cf(c: char) -> bool {
    c.is_control() || matches!(c, '\u{200c}' | '\u{200d}') || is_refused_char(c)
}

/// Whether a text may be typed at a gate: at most [`crate::limits::MAX_GATE_TEXT_CHARS`] characters, and none that typed
/// text refuses. A source of answers asks this where the text is typed, and the runner asks it again before it writes.
pub fn is_good_typed_text(text: &str) -> bool {
    code_points(text) <= crate::limits::MAX_GATE_TEXT_CHARS && !text.chars().any(is_refused_char)
}

/// The files that a tool loads by itself from a project. The trust scan and the gate output check both read this list.
pub const TOOL_CONFIG_FILES: [&str; 4] = [
    ".claude/settings.json",
    ".claude/settings.local.json",
    ".mcp.json",
    ".kiro/settings/mcp.json",
];

/// The folders of such files, without a trailing slash.
pub const TOOL_CONFIG_FOLDERS: [&str; 5] = [
    ".kiro/agents",
    ".claude/agents",
    ".claude/commands",
    ".claude/hooks",
    ".claude/skills",
];

/// Why a path may not be a gate output: the runner writes a person's text there, so it may not name a file the engine
/// or a tool loads by itself (spec: "Output paths"). The paths are compared without regard to case.
pub fn gate_path_problem(path: &str) -> Option<&'static str> {
    if path.chars().any(is_refused_char) {
        return Some("holds a character that typed text cannot hold");
    }
    let lower = path.to_lowercase();
    let segments: Vec<&str> = lower.split('/').collect();
    if segments.contains(&".git") {
        return Some("is inside a `.git` folder");
    }
    if segments.first() == Some(&".konductor") {
        return Some("is inside the `.konductor` folder");
    }
    if TOOL_CONFIG_FILES.contains(&lower.as_str())
        || TOOL_CONFIG_FOLDERS.iter().any(|dir| {
            lower
                .strip_prefix(dir)
                .is_some_and(|rest| rest.starts_with('/'))
        })
    {
        return Some("is a tool configuration file");
    }
    None
}

/// The number of code points in a text, which is how every length limit counts.
pub fn code_points(text: &str) -> usize {
    text.chars().count()
}

/// The byte ranges of the template references in a text: `{`, a name, `.`, a name, `}`, as the spec's pattern
/// `\{[a-z0-9][a-z0-9-]*\.[a-z_][a-z0-9_-]*\}` says. Any other `{` or `}` is literal. One pass: an attempt stops at the
/// first byte that cannot continue it, and the next attempt starts there, so the cost is linear in the text.
pub fn template_references(text: &str) -> Vec<std::ops::Range<usize>> {
    let bytes = text.as_bytes();
    let mut found = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'{' {
            i += 1;
            continue;
        }
        match reference_end(bytes, i) {
            Ok(end) => {
                found.push(i..end);
                i = end;
            }
            // Resume at the byte that broke the match, which may itself be a `{`.
            Err(stopped) => i = stopped.max(i + 1),
        }
    }
    found
}

/// The end of a reference that starts at `open`, or the index where the match failed. The one matcher: the template
/// parser and [`template_references`] both use it.
pub(crate) fn reference_end(bytes: &[u8], open: usize) -> Result<usize, usize> {
    let at = |i: usize| bytes.get(i).copied();
    let mut i = open + 1;
    if !matches!(at(i), Some(b'a'..=b'z' | b'0'..=b'9')) {
        return Err(i);
    }
    i += 1;
    while matches!(at(i), Some(b'a'..=b'z' | b'0'..=b'9' | b'-')) {
        i += 1;
    }
    if at(i) != Some(b'.') {
        return Err(i);
    }
    i += 1;
    if !matches!(at(i), Some(b'a'..=b'z' | b'_')) {
        return Err(i);
    }
    i += 1;
    while matches!(at(i), Some(b'a'..=b'z' | b'0'..=b'9' | b'_' | b'-')) {
        i += 1;
    }
    if at(i) == Some(b'}') {
        Ok(i + 1)
    } else {
        Err(i)
    }
}
