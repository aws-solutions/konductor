// SPDX-License-Identifier: Apache-2.0
//! The template parser: the grammar, the escape, rendering, and hostile text.

use std::collections::BTreeMap;

use workflow_core::rules::template_references;
use workflow_core::source_map::SourceMap;
use workflow_core::template::{parse, Segment, Values};
use workflow_core::yaml::{load, Node};

fn params(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
    pairs
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect()
}

fn outputs(entries: &[(&str, &str, &str)]) -> BTreeMap<(String, String), String> {
    entries
        .iter()
        .map(|(s, n, p)| ((s.to_string(), n.to_string()), p.to_string()))
        .collect()
}

/// The text rendered with the given params and no outputs.
fn render_with(text: &str, pairs: &[(&str, &str)]) -> String {
    parse(text).render(&Values {
        params: &params(pairs),
        outputs: &outputs(&[]),
    })
}

fn names_in(text: &str) -> Vec<String> {
    parse(text)
        .references()
        .map(|r| format!("{}.{}", r.scope, r.name))
        .collect()
}

#[test]
fn references_follow_the_pattern_of_the_spec() {
    assert_eq!(names_in("{run.goal}"), ["run.goal"]);
    assert_eq!(names_in("{a.b-c}"), ["a.b-c"]);
    assert_eq!(names_in("{1.a} {0-9.x_y}"), ["1.a", "0-9.x_y"]);
    for literal in [
        "{1.5}", "{a.}", "{.b}", "{A.b}", "{é.x}", "{a.b }", "{a.B}", "{-a.b}", "{a}", "{}",
    ] {
        assert_eq!(names_in(literal), Vec::<String>::new(), "{literal}");
        assert_eq!(render_with(literal, &[]), literal, "{literal}");
    }
}

#[test]
fn a_reference_to_the_run_is_a_param_and_any_other_scope_is_a_stage() {
    let template = parse("{run.goal} {plan.design}");
    let found: Vec<_> = template.references().collect();
    assert!(found[0].is_param() && !found[1].is_param());
    assert_eq!(
        (found[1].scope.as_str(), found[1].name.as_str()),
        ("plan", "design")
    );
}

#[test]
fn a_stage_whose_name_looks_like_run_is_a_stage_and_renders_from_the_outputs() {
    let template = parse("{runner.x} {r1.x} {run-2.x} {run.x}");
    let flags: Vec<_> = template.references().map(|r| r.is_param()).collect();
    assert_eq!(flags, [false, false, false, true]);
    let rendered = template.render(&Values {
        params: &params(&[("x", "P")]),
        outputs: &outputs(&[
            ("runner", "x", "a.md"),
            ("r1", "x", "b.md"),
            ("run-2", "x", "c.md"),
        ]),
    });
    assert_eq!(rendered, "a.md b.md c.md P");
}

#[test]
fn the_matcher_of_the_parser_is_the_matcher_of_the_rules() {
    for text in [
        "{run.goal} and {plan.design}",
        "{{run.goal}}",
        "{a{run.goal}",
        "é{run.goal}😀{a.b}",
        "{severity, file, line}",
    ] {
        let spans: Vec<_> = parse(text).references().map(|r| r.span.clone()).collect();
        assert_eq!(spans, template_references(text), "{text}");
    }
}

#[test]
fn a_text_with_no_reference_renders_as_itself() {
    let alphabet = ["{", "}", ".", "\\", "a", "1", "-", "_", "é", "😀"];
    let mut checked = 0;
    let mut stack: Vec<usize> = Vec::new();
    // Every string of length 0 to 6, counted in base 10 by an odometer.
    for length in 0..=6 {
        stack.clear();
        stack.resize(length, 0);
        loop {
            let text: String = stack.iter().map(|&i| alphabet[i]).collect();
            if template_references(&text).is_empty() {
                assert_eq!(render_with(&text, &[]), text, "{text:?}");
                assert_eq!(parse(&text).escaped, 0);
                checked += 1;
            }
            let Some(at) = stack.iter().rposition(|&i| i + 1 < alphabet.len()) else {
                break;
            };
            stack[at] += 1;
            stack[at + 1..].iter_mut().for_each(|i| *i = 0);
        }
    }
    assert!(checked > 100_000, "{checked} strings");
}

#[test]
fn a_run_of_backslashes_before_a_reference_halves_and_an_odd_one_escapes() {
    let cases = [
        (0, "V"),
        (1, "{run.x}"),
        (2, "\\V"),
        (3, "\\{run.x}"),
        (4, "\\\\V"),
        (5, "\\\\{run.x}"),
    ];
    for (count, expected) in cases {
        let text = format!("{}{{run.x}}", "\\".repeat(count));
        assert_eq!(render_with(&text, &[("x", "V")]), expected, "{count}");
    }
}

#[test]
fn a_backslash_that_is_not_before_a_reference_is_literal() {
    for text in ["\\{1.5}", "a\\b", "\\\\", "\\", "x\\{", "{run.x\\}"] {
        assert_eq!(render_with(text, &[("x", "V")]), text, "{text}");
    }
    // The brace after the backslash does not start a reference, so the backslash stays.
    assert_eq!(render_with("\\{{run.x}", &[("x", "V")]), "\\{V");
}

#[test]
fn an_escaped_reference_is_counted_and_not_a_reference() {
    let template = parse("\\{a.b} {c.d} \\\\{e.f} {g.h}");
    assert_eq!(template.escaped, 1);
    let found: Vec<_> = template
        .references()
        .map(|r| (r.name.as_str(), r.ordinal))
        .collect();
    assert_eq!(found, [("d", 1), ("f", 2), ("h", 3)]);
}

#[test]
fn the_span_of_a_reference_is_the_braces_in_the_text() {
    let text = "é\\\\{run.x}😀{a.b}";
    for reference in parse(text).references() {
        let slice = &text[reference.span.clone()];
        assert!(slice.starts_with('{') && slice.ends_with('}'), "{slice}");
    }
}

#[test]
fn a_value_that_looks_like_a_reference_is_not_read_again() {
    let value = "{run.goal} \\{x.y} {plan.design} \\\\";
    let rendered = render_with("{run.diff}", &[("diff", value), ("goal", "G")]);
    assert_eq!(rendered, value);
    let both = render_with(
        "{run.diff}|{run.goal}",
        &[("diff", "{run.goal}"), ("goal", "G")],
    );
    assert_eq!(both, "{run.goal}|G");
}

#[test]
fn an_output_reference_renders_the_declared_path() {
    let template = parse("Read {plan.design} and {plan.design} again, then {run.topic}.");
    let rendered = template.render(&Values {
        params: &params(&[("topic", "CHANGELOG")]),
        outputs: &outputs(&[("plan", "design", "docs/DESIGN.md")]),
    });
    assert_eq!(
        rendered,
        "Read docs/DESIGN.md and docs/DESIGN.md again, then CHANGELOG."
    );
}

#[test]
fn an_unset_optional_param_renders_as_nothing() {
    assert_eq!(render_with("a{run.pr_url}b", &[]), "ab");
    assert_eq!(render_with("a{run.pr_url}b", &[("pr_url", "")]), "ab");
}

#[test]
fn values_are_inserted_as_they_are_and_the_literal_text_is_kept() {
    let value = "  line one\r\nline two\r\n  ";
    let rendered = render_with("{run.diff}\n\nafter\r\n", &[("diff", value)]);
    assert_eq!(rendered, format!("{value}\n\nafter\r\n"));
}

// --- Hostile text ----------------------------------------------------------------------------------------------------

#[test]
fn a_million_braces_parse_in_one_pass() {
    let text = "{".repeat(1 << 20);
    assert_eq!(render_with(&text, &[]), text);
    let text = "{a.".repeat(350_000);
    assert_eq!(render_with(&text, &[]), text);
    let text = "{a".repeat(500_000);
    assert_eq!(render_with(&text, &[]), text);
    // Nested braces around one reference: only the inner pair is a reference.
    let depth = 1 << 19;
    let text = format!("{}run.x{}", "{".repeat(depth), "}".repeat(depth));
    let expected = format!("{}V{}", "{".repeat(depth - 1), "}".repeat(depth - 1));
    assert_eq!(render_with(&text, &[("x", "V")]), expected);
    // A backslash and a brace, then a long tail that never closes: the tail is read once more, not once per brace.
    let text = format!("\\{{{}", "a".repeat(1 << 20));
    assert_eq!(render_with(&text, &[]), text);
    let text = format!("{}{{{}", "\\".repeat(1 << 19), "a".repeat(1 << 20));
    assert_eq!(render_with(&text, &[]), text);
}

#[test]
fn a_million_backslashes_before_a_reference_parse_in_one_pass() {
    let text = format!("{}{{run.x}}", "\\".repeat(1 << 20));
    let rendered = render_with(&text, &[("x", "V")]);
    assert_eq!(rendered, format!("{}V", "\\".repeat(1 << 19)));
    let text = format!("{}{{run.x}}", "\\".repeat((1 << 20) + 1));
    assert_eq!(
        render_with(&text, &[("x", "V")]),
        format!("{}{{run.x}}", "\\".repeat(1 << 19))
    );
}

#[test]
fn a_prompt_at_the_length_limit_with_many_references_parses_in_one_pass() {
    let text = "{run.x}".repeat(32_768 / 7);
    assert_eq!(parse(&text).references().count(), 32_768 / 7);
    let text = "\\{".repeat(16_384);
    assert_eq!(render_with(&text, &[]), text);
}

#[test]
fn braces_next_to_multibyte_characters_split_on_character_boundaries() {
    assert_eq!(
        render_with(
            "é{run.x}😀{run.x}e\u{301}{{run.x}}\u{a0}{run.x}\u{ff5b}",
            &[("x", "V")]
        ),
        "éV😀Ve\u{301}{V}\u{a0}V\u{ff5b}"
    );
    // A full-width brace is not a brace of the grammar.
    assert_eq!(names_in("\u{ff5b}run.x\u{ff5d}"), Vec::<String>::new());
    assert_eq!(render_with("é\\{run.x}😀", &[("x", "V")]), "é{run.x}😀");
    assert_eq!(render_with("😀{é", &[]), "😀{é");
}

#[test]
fn the_parts_of_a_parsed_text_hold_every_byte_of_the_text_when_nothing_is_escaped() {
    let text = "a {run.x} b {plan.out} c {not a reference} d";
    let joined: String = parse(text)
        .segments
        .iter()
        .map(|segment| match segment {
            Segment::Literal(text) => text.clone(),
            Segment::Reference(r) => text[r.span.clone()].to_string(),
        })
        .collect();
    assert_eq!(joined, text);
}

// --- The escape in the three styles of YAML scalar ---------------------------------------------------------------------

/// The decoded text of the value of `x` in a one-key document.
fn decoded(document: &str) -> Option<String> {
    let loaded = load(document, &SourceMap::new(document));
    if !loaded.problems.is_empty() {
        return None;
    }
    let Some(Node::Map(map)) = loaded.root else {
        return None;
    };
    match &map.entries[0].value {
        Node::Scalar(scalar) => Some(scalar.text.clone()),
        _ => None,
    }
}

#[test]
fn the_escape_is_the_same_in_plain_block_and_double_quoted_scalars() {
    let documents = [
        "x: \\{run.x}\n",
        "x: '\\{run.x}'\n",
        "x: |-\n  \\{run.x}\n",
        "x: >-\n  \\{run.x}\n",
        "x: \"\\\\{run.x}\"\n",
    ];
    for document in documents {
        let text = decoded(document).unwrap_or_else(|| panic!("{document:?} is not read"));
        assert_eq!(text, "\\{run.x}", "{document:?}");
        assert_eq!(render_with(&text, &[("x", "V")]), "{run.x}", "{document:?}");
    }
}

#[test]
fn two_escaped_backslashes_in_a_double_quoted_scalar_are_one_backslash_before_the_reference() {
    let text = decoded("x: \"\\\\\\\\{run.x}\"\n").unwrap();
    assert_eq!(text, "\\\\{run.x}");
    assert_eq!(render_with(&text, &[("x", "V")]), "\\V");
}

#[test]
fn a_single_backslash_before_a_brace_in_a_double_quoted_scalar_is_a_yaml_error() {
    assert_eq!(decoded("x: \"\\{run.x}\"\n"), None);
}
