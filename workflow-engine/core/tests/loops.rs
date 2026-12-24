// SPDX-License-Identifier: Apache-2.0
//! The loop keys of slice 4: `on_fail`, `max_iterations` and `on_exhausted`, and the rules that need every stage. A
//! build reads them only with the `preview-slice-4` feature.
#![cfg(feature = "preview-slice-4")]

mod common;

use common::{check, codes, only};
use workflow_core::model::OnExhausted;
use workflow_core::Code;

const HEAD: &str = "format: konductor/1
version: 0.1.0
intent:
  outcome: Do it.
stages:
";

/// A workflow of agent stages. Each entry is the name of a stage and the extra lines of its mapping.
fn workflow(stages: &[(&str, &str)]) -> String {
    let mut text = HEAD.to_string();
    for (name, extra) in stages {
        text.push_str(&format!("  - name: {name}\n    agent: k-architect\n"));
        for line in extra.lines() {
            text.push_str(&format!("    {line}\n"));
        }
    }
    text
}

#[test]
fn a_loop_has_its_defaults() {
    let checked = check(&workflow(&[("write", ""), ("review", "on_fail: write")]));
    assert_eq!(checked.diagnostics, vec![]);
    let workflow = checked.workflow.unwrap();
    assert_eq!(workflow.stages[0].on_fail, None);
    let rule = workflow.stages[1].on_fail.as_ref().unwrap();
    assert_eq!(rule.target, "write");
    assert_eq!(rule.max_iterations, 3);
    assert_eq!(rule.on_exhausted, OnExhausted::Halt);
}

#[test]
fn the_three_keys_are_read_and_flow_show_prints_them() {
    let text = workflow(&[
        ("write", ""),
        (
            "review",
            "on_fail: write\nmax_iterations: 20\non_exhausted: continue",
        ),
    ]);
    let checked = check(&text);
    assert_eq!(checked.diagnostics, vec![]);
    let json = checked.workflow.unwrap().to_json().compact();
    assert!(
        json.contains(r#""on_fail":"write""#)
            && json.contains(r#""max_iterations":20"#)
            && json.contains(r#""on_exhausted":"continue""#),
        "{json}"
    );
}

#[test]
fn a_stage_can_be_its_own_entry() {
    let checked = check(&workflow(&[("fix", "on_fail: fix\nmax_iterations: 2")]));
    assert_eq!(checked.diagnostics, vec![]);
}

#[test]
fn on_fail_that_names_no_stage_or_a_later_stage_is_loop_target_invalid_at_the_value() {
    for target in ["nowhere", "later"] {
        let text = workflow(&[("first", &format!("on_fail: {target}")), ("later", "")]);
        let checked = check(&text);
        let d = only(&checked);
        assert_eq!(d.code, Code::LoopTargetInvalid, "{target}");
        assert_eq!(d.path, "stages.first.on_fail");
        assert_eq!((d.line, d.column), (8, 14), "{target}");
    }
}

#[test]
fn on_fail_must_be_a_string() {
    let checked = check(&workflow(&[("first", "on_fail: 7")]));
    assert_eq!(codes(&checked), ["WRONG_TYPE"]);
}

#[test]
fn max_iterations_is_a_whole_number_from_2_to_20() {
    for value in ["2", "20", "+5", "0x5", "0o3", "0x14"] {
        let checked = check(&workflow(&[(
            "fix",
            &format!("on_fail: fix\nmax_iterations: {value}"),
        )]));
        assert_eq!(checked.diagnostics, vec![], "{value}");
    }
    for value in ["1", "21", "-3", "0x15", "0o1"] {
        let checked = check(&workflow(&[(
            "fix",
            &format!("on_fail: fix\nmax_iterations: {value}"),
        )]));
        assert_eq!(codes(&checked), ["INVALID_VALUE"], "{value}");
    }
    for value in ["'3'", "3.5", "true", "[3]"] {
        let checked = check(&workflow(&[(
            "fix",
            &format!("on_fail: fix\nmax_iterations: {value}"),
        )]));
        assert_eq!(codes(&checked), ["WRONG_TYPE"], "{value}");
    }
}

#[test]
fn on_exhausted_is_halt_or_continue() {
    for value in ["halt", "continue"] {
        let checked = check(&workflow(&[(
            "fix",
            &format!("on_fail: fix\non_exhausted: {value}"),
        )]));
        assert_eq!(checked.diagnostics, vec![], "{value}");
    }
    let wrong = check(&workflow(&[("fix", "on_fail: fix\non_exhausted: stop")]));
    assert_eq!(codes(&wrong), ["INVALID_VALUE"]);
    let typed = check(&workflow(&[("fix", "on_fail: fix\non_exhausted: 1")]));
    assert_eq!(codes(&typed), ["WRONG_TYPE"]);
}

#[test]
fn a_limit_or_an_exhausted_choice_without_on_fail_is_missing_key_at_the_stage() {
    for extra in ["max_iterations: 3", "on_exhausted: halt"] {
        let checked = check(&workflow(&[("fix", extra)]));
        let d = only(&checked);
        assert_eq!(d.code, Code::MissingKey, "{extra}");
        assert_eq!(d.path, "stages.fix");
        assert_eq!(d.suggestion.as_deref(), Some("on_fail: <stage>"));
        assert!(d.message.contains("on_fail"), "{}", d.message);
    }
}

#[test]
fn bodies_that_share_a_stage_are_loop_overlap_at_the_later_tail() {
    // The second body touches the first at `review`, and the third contains the first.
    let touching = workflow(&[
        ("write", ""),
        ("review", "on_fail: write"),
        ("polish", "on_fail: review"),
    ]);
    let checked = check(&touching);
    let d = only(&checked);
    assert_eq!(d.code, Code::LoopOverlap);
    assert_eq!(d.path, "stages.polish.on_fail");
    assert!(
        d.message.contains("polish") && d.message.contains("review"),
        "{}",
        d.message
    );
    let nested = workflow(&[
        ("a", ""),
        ("b", ""),
        ("c", "on_fail: b"),
        ("d", "on_fail: a"),
    ]);
    assert_eq!(codes(&check(&nested)), ["LOOP_OVERLAP"]);
}

#[test]
fn the_message_of_an_overlap_names_the_first_earlier_tail_it_shares_a_stage_with() {
    let text = workflow(&[
        ("a", ""),
        ("b", "on_fail: a"),
        ("c", ""),
        ("d", "on_fail: c"),
        ("e", "on_fail: a"),
    ]);
    let checked = check(&text);
    let d = only(&checked);
    assert_eq!(d.code, Code::LoopOverlap);
    assert!(
        d.message.contains("`e`") && d.message.contains("`b`") && !d.message.contains("`d`"),
        "{}",
        d.message
    );
}

#[test]
fn disjoint_loops_are_fine() {
    let text = workflow(&[
        ("a", ""),
        ("b", "on_fail: a"),
        ("c", ""),
        ("d", "on_fail: c"),
        ("e", "on_fail: e"),
    ]);
    assert_eq!(check(&text).diagnostics, vec![]);
}

#[test]
fn a_loop_that_has_a_diagnostic_has_no_body_so_it_overlaps_nothing() {
    // The first loop has a bad limit, so the second loop is not an overlap of it.
    let text = workflow(&[
        ("a", ""),
        ("b", "on_fail: a\nmax_iterations: 99"),
        ("c", "on_fail: b"),
    ]);
    assert_eq!(codes(&check(&text)), ["INVALID_VALUE"]);
}

/// Stages that each loop alone 20 times, after `plain` stages that do not loop.
fn many_passes(plain: usize, looping: usize) -> String {
    let mut stages: Vec<(String, String)> = (0..plain)
        .map(|n| (format!("p{n}"), String::new()))
        .collect();
    stages.extend((0..looping).map(|n| {
        (
            format!("s{n}"),
            format!("on_fail: s{n}\nmax_iterations: 20"),
        )
    }));
    let borrowed: Vec<(&str, &str)> = stages
        .iter()
        .map(|(a, b)| (a.as_str(), b.as_str()))
        .collect();
    workflow(&borrowed)
}

#[test]
fn a_worst_case_of_100_sessions_is_fine_and_101_is_loop_too_long() {
    // 5 loops of 20 passes make 100.
    assert_eq!(check(&many_passes(0, 5)).diagnostics, vec![]);
    // One plain stage more makes 101, and the stage that crosses the limit is the last loop.
    let checked = check(&many_passes(1, 5));
    let d = only(&checked);
    assert_eq!(d.code, Code::LoopTooLong);
    assert_eq!(d.path, "stages.s4.on_fail");
}

#[test]
fn a_stage_in_no_body_that_crosses_the_limit_is_reported_at_the_nearest_earlier_loop() {
    // Five loops make 100, and a plain stage after them makes 101.
    let mut text = many_passes(0, 5);
    text.push_str("  - name: after\n    agent: k-architect\n");
    let checked = check(&text);
    let d = only(&checked);
    assert_eq!(d.code, Code::LoopTooLong);
    assert_eq!(d.path, "stages.s4.on_fail");
}

#[test]
fn the_keys_of_slice_3b_stay_unsupported_in_a_build_at_slice_4() {
    let text = workflow(&[("a", "")]).replacen(
        "  outcome: Do it.",
        "  outcome: Do it.\n  writes: [a.md]",
        1,
    );
    let checked = check(&text);
    let d = only(&checked);
    assert_eq!(d.code, Code::NotSupportedByThisBuild);
    assert_eq!(d.slice.map(|s| s.to_string()).as_deref(), Some("3b"));
    let run = check(&workflow(&[("a", "run: [make]")]));
    assert!(codes(&run).contains(&"NOT_SUPPORTED_BY_THIS_BUILD"));
}

#[test]
fn bodies_that_touch_end_to_end_do_not_overlap() {
    let text = workflow(&[
        ("a", "on_fail: a"),
        ("b", "on_fail: b"),
        ("c", "on_fail: c"),
    ]);
    assert_eq!(check(&text).diagnostics, vec![]);
}

#[test]
fn a_loop_that_has_a_diagnostic_counts_one_session_per_stage() {
    // Four loops of 20 passes make 80, and a plain stage makes 81. The loop with a target that is no stage would add 20
    // if it counted its limit, which is over 100 with the plain stage. It counts 1, so only the target is reported.
    let mut text = many_passes(0, 4);
    text.push_str(
        "  - name: bad\n    agent: k-architect\n    on_fail: nowhere\n    max_iterations: 20\n",
    );
    text.push_str("  - name: plain\n    agent: k-architect\n");
    let checked = check(&text);
    let d = only(&checked);
    assert_eq!(d.code, Code::LoopTargetInvalid);
}

#[test]
fn the_position_of_loop_too_long_is_the_nearest_earlier_loop_and_not_the_last_one() {
    // Four loops make 80, 21 plain stages make 101 at the last of them, and one more loop follows.
    let mut text = many_passes(0, 4);
    for n in 0..21 {
        text.push_str(&format!("  - name: plain{n}\n    agent: k-architect\n"));
    }
    text.push_str(
        "  - name: last\n    agent: k-architect\n    on_fail: last\n    max_iterations: 2\n",
    );
    let checked = check(&text);
    let d = only(&checked);
    assert_eq!(d.code, Code::LoopTooLong);
    assert_eq!(d.path, "stages.s3.on_fail");
}

#[test]
fn the_loops_read_from_a_kept_copy_are_the_loop_bodies_of_the_checked_workflow() {
    use workflow_core::events::loop_spans;
    let corpus = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../workflow-canvas/api/corpus-loops/loop-valid.yml");
    let texts = [
        std::fs::read_to_string(corpus).unwrap(),
        workflow(&[("fix", "on_fail: fix")]),
        workflow(&[("a", ""), ("b", "on_fail: a"), ("c", ""), ("d", "on_fail: d")]),
        workflow(&[("a", ""), ("b", "")]),
        format!(
            "{HEAD}  - {{name: a, agent: k-architect}}\n  - {{name: b, agent: k-architect, on_fail: a}}\n"
        ),
    ];
    for text in &texts {
        let checked = check(text);
        let workflow = checked
            .workflow
            .unwrap_or_else(|| panic!("{:#?}", checked.diagnostics));
        let bodies: Vec<(String, String)> = workflow
            .loop_bodies()
            .into_iter()
            .map(|(entry, tail)| {
                (
                    workflow.stages[entry].name.clone(),
                    workflow.stages[tail].name.clone(),
                )
            })
            .collect();
        let spans: Vec<(String, String)> = loop_spans(text)
            .into_iter()
            .map(|span| (span.entry, span.tail))
            .collect();
        assert_eq!(spans, bodies, "{text}");
    }
    // A target that names no stage at or before its tail is no loop in either reader.
    for text in [
        workflow(&[("a", "on_fail: b"), ("b", "")]),
        workflow(&[("a", "on_fail: nowhere")]),
    ] {
        assert!(loop_spans(&text).is_empty(), "{text}");
    }
}

#[test]
fn the_view_names_the_loop_keys_the_file_writes_and_no_default() {
    let view = |extra: &str| {
        let text = workflow(&[("write", ""), ("review", extra)]);
        let checked = check(&text);
        workflow_core::view::workflow_view(&checked.workflow.expect("valid"), &text).compact()
    };
    let plain = view("on_fail: write");
    assert!(plain.contains(r#""on_fail":"write""#), "{plain}");
    assert!(
        !plain.contains("max_iterations") && !plain.contains("on_exhausted"),
        "{plain}"
    );
    let full = view("on_fail: write\nmax_iterations: 3\non_exhausted: halt");
    assert!(
        full.contains(r#""max_iterations":3"#) && full.contains(r#""on_exhausted":"halt""#),
        "{full}"
    );
    assert!(!view("").contains("on_fail"));
}
