// SPDX-License-Identifier: Apache-2.0
//! Stage prompt templates: text with `{run.<param>}` and `{<stage>.<output>}` references, parsed once into segments.
//!
//! A reference is `{`, a scope, `.`, a name and `}`, as the one matcher in `rules` says. Any other brace is literal text.
//! A backslash run directly before a reference-shaped `{...}` is the escape: each pair is one literal backslash, and a
//! left-over backslash makes the braces literal text and is dropped. A backslash anywhere else is literal. The rule is
//! about the decoded text, after YAML has read the scalar.
//!
//! Rendering walks the segments and fills each reference from the values. A value is inserted as it is and never read
//! again, so a param that holds `{run.goal}` stays that text.

use std::collections::BTreeMap;
use std::ops::Range;

use crate::rules::reference_end;

/// The scope that names the run's own params, as in `{run.goal}`.
pub const RUN_SCOPE: &str = "run";

/// A reference found in a text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reference {
    /// `run`, or the name of a stage.
    pub scope: String,
    /// A param name when the scope is `run`, an output name otherwise.
    pub name: String,
    /// The byte offsets of `{...}` in the text given to `parse`.
    pub span: Range<usize>,
    /// The place of this match among every reference-shaped match of the text, escaped ones counted. A finding is put
    /// at the raw occurrence with the same ordinal.
    pub ordinal: usize,
}

impl Reference {
    /// Whether the reference names a param of the run.
    pub fn is_param(&self) -> bool {
        self.scope == RUN_SCOPE
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Segment {
    Literal(String),
    Reference(Reference),
}

/// A text split into literal parts and references.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Template {
    pub segments: Vec<Segment>,
    /// The number of reference-shaped matches that the escape turned into literal text.
    pub escaped: usize,
}

/// What a render fills references from.
#[derive(Debug, Clone, Copy)]
pub struct Values<'a> {
    /// Param name to value. A param with no entry renders as the empty string.
    pub params: &'a BTreeMap<String, String>,
    /// Stage name and output name to the declared path of the output.
    pub outputs: &'a BTreeMap<(String, String), String>,
}

impl Values<'_> {
    /// The value of a reference, or the empty string when there is none.
    pub fn resolve(&self, reference: &Reference) -> &str {
        let value = if reference.is_param() {
            self.params.get(&reference.name)
        } else {
            // Known limit: the two clones only build the map key, which is cheap at prompt sizes.
            self.outputs
                .get(&(reference.scope.clone(), reference.name.clone()))
        };
        value.map_or("", String::as_str)
    }
}

impl Template {
    /// The references that are not escaped, in order.
    pub fn references(&self) -> impl Iterator<Item = &Reference> {
        self.segments.iter().filter_map(|segment| match segment {
            Segment::Reference(reference) => Some(reference),
            Segment::Literal(_) => None,
        })
    }

    /// The text with each reference replaced by its value.
    pub fn render(&self, values: &Values<'_>) -> String {
        let mut out = String::new();
        for segment in &self.segments {
            match segment {
                Segment::Literal(text) => out.push_str(text),
                Segment::Reference(reference) => out.push_str(values.resolve(reference)),
            }
        }
        out
    }
}

/// Parses a text. It never fails, and one pass costs time in proportion to the length: an attempt at a reference stops
/// at the first byte that cannot continue it, and the scan resumes there.
pub fn parse(text: &str) -> Template {
    let bytes = text.as_bytes();
    let mut template = Template::default();
    let mut literal = String::new();
    let mut ordinal = 0;
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => {
                let run_end = i + bytes[i..].iter().take_while(|&&b| b == b'\\').count();
                let slashes = run_end - i;
                match matched_reference(bytes, run_end) {
                    Some(end) if slashes % 2 == 1 => {
                        literal.push_str(&"\\".repeat(slashes / 2));
                        literal.push_str(&text[run_end..end]);
                        template.escaped += 1;
                        ordinal += 1;
                        i = end;
                    }
                    Some(end) => {
                        literal.push_str(&"\\".repeat(slashes / 2));
                        push_reference(&mut template, &mut literal, text, run_end..end, ordinal);
                        ordinal += 1;
                        i = end;
                    }
                    None => {
                        literal.push_str(&text[i..run_end]);
                        i = run_end;
                    }
                }
            }
            b'{' => match reference_end(bytes, i) {
                Ok(end) => {
                    push_reference(&mut template, &mut literal, text, i..end, ordinal);
                    ordinal += 1;
                    i = end;
                }
                Err(stopped) => {
                    // The bytes up to the one that broke the match hold no brace, and that byte is read again.
                    let resume = stopped.max(i + 1);
                    literal.push_str(&text[i..resume]);
                    i = resume;
                }
            },
            _ => {
                let next = bytes[i..]
                    .iter()
                    .position(|&b| b == b'\\' || b == b'{')
                    .map_or(bytes.len(), |at| i + at);
                literal.push_str(&text[i..next]);
                i = next;
            }
        }
    }
    if !literal.is_empty() {
        template.segments.push(Segment::Literal(literal));
    }
    template
}

/// The end of a reference that starts at `open`, if there is one.
fn matched_reference(bytes: &[u8], open: usize) -> Option<usize> {
    if bytes.get(open) == Some(&b'{') {
        reference_end(bytes, open).ok()
    } else {
        None
    }
}

fn push_reference(
    template: &mut Template,
    literal: &mut String,
    text: &str,
    span: Range<usize>,
    ordinal: usize,
) {
    if !literal.is_empty() {
        template
            .segments
            .push(Segment::Literal(std::mem::take(literal)));
    }
    // The braces and the dot are single bytes, so the inside splits at the dot.
    let inner = &text[span.start + 1..span.end - 1];
    let (scope, name) = inner.split_once('.').unwrap_or((inner, ""));
    template.segments.push(Segment::Reference(Reference {
        scope: scope.to_string(),
        name: name.to_string(),
        span,
        ordinal,
    }));
}
