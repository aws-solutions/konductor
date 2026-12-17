// SPDX-License-Identifier: Apache-2.0
//! Problems found while loading and checking a file, and their conversion into diagnostics.

use crate::diagnostic::{Code, Diagnostic};
use crate::keys::Slice;
use crate::source_map::SourceMap;

/// A range of bytes in the text. `end` is the first byte after the range.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Span {
    pub start: usize,
    pub end: usize,
}

impl Span {
    pub fn new(start: usize, end: usize) -> Span {
        Span { start, end }
    }

    pub fn is_empty(&self) -> bool {
        self.end <= self.start
    }
}

/// A step in a key path: a key, or the place of a list entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Seg {
    Key(String),
    Index(usize),
}

/// A finding, before its path and position are put into the form of a diagnostic.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Problem {
    pub code: Code,
    pub path: Vec<Seg>,
    pub span: Span,
    pub message: String,
    pub suggestion: Option<String>,
    /// The slice that adds the key, for `NOT_SUPPORTED_BY_THIS_BUILD`.
    pub slice: Option<Slice>,
}

impl Problem {
    pub fn new(code: Code, path: &[Seg], span: Span, message: impl Into<String>) -> Problem {
        Problem {
            code,
            path: path.to_vec(),
            span,
            message: message.into(),
            suggestion: None,
            slice: None,
        }
    }

    pub fn with_slice(mut self, slice: Slice) -> Problem {
        self.slice = Some(slice);
        self
    }

    pub fn with_suggestion(mut self, suggestion: impl Into<String>) -> Problem {
        self.suggestion = Some(suggestion.into());
        self
    }
}

/// Whether a value is short and plain enough to show. A longer value, or a value of 12 or more characters with a digit
/// in it, may be an access key, a token or a hash.
pub(crate) fn is_shown(text: &str) -> bool {
    let length = text.chars().count();
    let plain = length > 0
        && length <= 24
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '~' | '-'));
    let long_with_digit = length >= 12 && text.chars().any(|c| c.is_ascii_digit());
    plain && !long_with_digit && !has_secret_prefix(text)
}

/// Names a value in a message only if it is short and plain. Anything else is never echoed.
pub fn quote(text: &str) -> String {
    if is_shown(text) {
        format!("`{text}`")
    } else {
        NOT_SHOWN.to_string()
    }
}

pub(crate) const NOT_SHOWN: &str = "(not shown)";

/// A character that a credential is made of: a letter, a digit, or one of `+ / _ -`. A `=` is not in the set, because
/// console text ends a token at it, so a base64 padding never reaches the test.
pub(crate) fn is_key_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '_' | '-')
}

/// Whether one token of console text may be a credential. A message quotes with [`quote`], which shows only short plain
/// values. Console text keeps its words, paths and URLs, with one cost named below, so this asks only the secret
/// questions, of a token that has no control characters and no punctuation at either end:
/// - it has the shape of a known credential: `AKIA` or `ASIA` and 16 or more key characters, `xox`, a letter and `-`,
///   `sk-` and 20 or more key characters, or `ghp_`, `gho_`, `ghs_`, `github_pat_` or `eyJ` and anything after it. A
///   word that only starts like one, such as `Asia`, `xoxo` or `sk-learn`, is not hidden;
/// - or it has 20 or more characters that are all key characters, with a digit and a letter. A token with a `/` also
///   needs an upper case letter, a lower case letter and a digit, because a path is usually all lower case and a key
///   is not. A dot is outside the set, so a file name or a host name never matches. The cost: a token of 20 or more
///   letters, digits and `+ / _ -` that holds a digit and a letter is hidden even when it is an id or a git hash, such
///   as `123e4567-e89b-12d3-a456-426614174000`, and a token with a `/` is hidden when it also mixes upper case, lower
///   case and a digit, such as `/Users/jsmith/Documents/MyProject2/src`. The rule is not loosened, because a real
///   secret has the same shape (an AWS secret key holds `/` and `+`, and some API keys are UUIDs).
pub(crate) fn looks_like_secret(token: &str) -> bool {
    has_key_prefix(token) || has_key_shape(token)
}

/// The prefixes are matched in the letter case that the services use, so a word such as `eyjafjallajokull` is not taken
/// for a token.
fn has_key_prefix(token: &str) -> bool {
    let key_tail =
        |tail: &str, least: usize| tail.chars().count() >= least && tail.chars().all(is_key_char);
    if let Some(tail) = token
        .strip_prefix("AKIA")
        .or_else(|| token.strip_prefix("ASIA"))
    {
        return key_tail(tail, 16);
    }
    if let Some(tail) = token.strip_prefix("sk-") {
        return key_tail(tail, 20);
    }
    if let Some(tail) = token.strip_prefix("xox") {
        let mut chars = tail.chars();
        return chars.next().is_some_and(|c| c.is_ascii_lowercase()) && chars.next() == Some('-');
    }
    ["ghp_", "gho_", "ghs_", "github_pat_", "eyJ"]
        .iter()
        .any(|prefix| token.starts_with(prefix))
}

fn has_key_shape(token: &str) -> bool {
    if token.chars().count() < 20 || !token.chars().all(is_key_char) {
        return false;
    }
    let has = |test: fn(&char) -> bool| token.chars().any(|c| test(&c));
    if !has(char::is_ascii_digit) || !has(char::is_ascii_alphabetic) {
        return false;
    }
    !token.contains('/') || (has(char::is_ascii_uppercase) && has(char::is_ascii_lowercase))
}

// Prefixes that credentials of well-known services start with.
pub(crate) fn has_secret_prefix(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    [
        "akia",
        "asia",
        "ghp_",
        "gho_",
        "ghs_",
        "github_pat_",
        "xox",
        "sk-",
        "eyj",
    ]
    .iter()
    .any(|prefix| lower.starts_with(prefix))
}

/// Turns problems into diagnostics, in the order of the text. `stage_names` holds, for each place in the `stages`
/// list, the name that addresses the stage in a path, or `None` when its name is missing, malformed or already used.
pub fn to_diagnostics(
    problems: Vec<Problem>,
    file: &str,
    map: &SourceMap,
    stage_names: &[Option<String>],
) -> Vec<Diagnostic> {
    let mut ordered: Vec<(usize, Problem)> =
        problems.into_iter().map(|p| (p.span.start, p)).collect();
    // A stable sort keeps the order of discovery for findings at one place.
    ordered.sort_by_key(|(start, _)| *start);
    ordered
        .into_iter()
        .map(|(_, problem)| {
            let start = map.position(problem.span.start);
            let end = map.position(problem.span.end.max(problem.span.start));
            Diagnostic {
                code: problem.code,
                severity: problem.code.severity(),
                file: file.to_string(),
                path: format_path(&problem.path, stage_names),
                line: start.line,
                column: start.column,
                end_line: end.line,
                end_column: end.column,
                // The contract says the message of a key or text from a later slice names the slice.
                message: match (problem.code, problem.slice) {
                    (Code::NotSupportedByThisBuild, Some(slice)) => {
                        format!("{} Slice {slice} adds it.", problem.message)
                    }
                    _ => problem.message,
                },
                suggestion: problem.suggestion,
                slice: problem.slice,
            }
        })
        .collect()
}

fn format_path(path: &[Seg], stage_names: &[Option<String>]) -> String {
    let mut out = String::new();
    for (n, seg) in path.iter().enumerate() {
        match seg {
            Seg::Key(key) => {
                if !out.is_empty() {
                    out.push('.');
                }
                // A path holds the keys of the file, so it gets the same care as a message.
                out.push_str(if is_shown(key) { key } else { NOT_SHOWN });
            }
            Seg::Index(index) => {
                // Only the `stages` list of the workflow is addressed by name, not a list of that name deeper down.
                let after_stages = n == 1 && path[0] == Seg::Key("stages".to_string());
                match stage_names.get(*index).and_then(Option::as_ref) {
                    Some(name) if after_stages => {
                        out.push('.');
                        // A stage name already follows the name pattern, so only a credential prefix hides it.
                        out.push_str(if has_secret_prefix(name) {
                            NOT_SHOWN
                        } else {
                            name
                        });
                    }
                    _ => out.push_str(&format!("[{index}]")),
                }
            }
        }
    }
    out
}
