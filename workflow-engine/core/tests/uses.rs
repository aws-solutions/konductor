// SPDX-License-Identifier: Apache-2.0
//! The stage kind of slice 7: `uses`, and the keys a `uses` stage takes.
#![cfg(feature = "preview-slice-7")]

mod common;

use common::{check, check_with, codes, only, place, MemorySource};

const HEAD: &str = "format: konductor/1
version: 0.1.0
intent:
  outcome: Do it.
  accept:
    - id: a
      file: A.md
stages:
  - name: write
    agent: k-developer
";

/// The workflow with a stage `check` after `write`, from the lines of `check` after its name, with no indent. The
/// first of those lines is line 12.
fn wf(lines: &str) -> String {
    let mut text = format!("{HEAD}  - name: check\n");
    for line in lines.lines() {
        text.push_str("    ");
        text.push_str(line);
        text.push('\n');
    }
    text
}

/// The one diagnostic of a check: its code, its path and its place.
fn one(lines: &str) -> (&'static str, String, (usize, usize, usize, usize)) {
    let checked = check(&wf(lines));
    let d = only(&checked);
    (d.code.as_str(), d.path.clone(), place(d))
}

#[test]
fn a_uses_stage_checks_clean_and_its_target_is_not_read() {
    // A target that would not check clean is beside it, so a check that read it would report.
    let source = MemorySource::with("review-code.yml", b"stages: 5\n");
    let checked = check_with(
        &wf("uses: review-code\non_fail: write\nmax_iterations: 3"),
        &source,
    );
    assert_eq!(checked.diagnostics, vec![]);
    let workflow = checked.workflow.expect("valid");
    let stage = &workflow.stages[1];
    assert_eq!(stage.uses.as_deref(), Some("review-code"));
    assert_eq!(stage.agent, "");
    assert_eq!(stage.on_fail.as_ref().map(|r| r.max_iterations), Some(3));
}

#[test]
fn a_bare_name_and_a_library_name_are_clean() {
    for value in ["review-code", "library/review-code"] {
        let checked = check(&wf(&format!("uses: {value}")));
        assert_eq!(checked.diagnostics, vec![], "{value}");
    }
}

#[test]
fn uses_beside_agent_is_only_stage_kind_ambiguous() {
    assert_eq!(
        one("uses: review-code\nagent: k-developer\nprompt: Do it."),
        (
            "STAGE_KIND_AMBIGUOUS",
            "stages.check".to_string(),
            (11, 5, 15, 1)
        )
    );
}

#[test]
fn with_beside_uses_and_another_kind_key_is_only_stage_kind_ambiguous() {
    for kind in ["agent: k-developer", "human_review: Look."] {
        let checked = check(&wf(&format!(
            "uses: review-code\n{kind}\nwith: {{ target: a }}"
        )));
        assert_eq!(codes(&checked), ["STAGE_KIND_AMBIGUOUS"], "{kind}");
    }
}

#[test]
fn cc_or_cf_refuses_a_tab_and_the_joiners_that_typed_text_takes() {
    use workflow_core::rules::is_cc_or_cf;
    assert!(['\t', '\n', '\u{200b}', '\u{200c}', '\u{200d}']
        .into_iter()
        .all(is_cc_or_cf));
    assert!(!is_cc_or_cf('a'));
}

#[test]
fn a_uses_value_that_is_not_a_string_is_wrong_type() {
    assert_eq!(
        one("uses: 5"),
        (
            "WRONG_TYPE",
            "stages.check.uses".to_string(),
            (12, 11, 12, 12)
        )
    );
}

#[test]
fn a_uses_value_that_is_not_a_workflow_name_is_invalid_name() {
    for value in ["a/b", "Library/x", "review-code.yml"] {
        let end = 11 + value.len();
        assert_eq!(
            one(&format!("uses: {value}")),
            (
                "INVALID_NAME",
                "stages.check.uses".to_string(),
                (12, 11, 12, end)
            ),
            "{value}"
        );
    }
}

#[test]
fn a_key_that_only_a_session_reads_is_invalid_value_at_its_value() {
    for line in ["prompt: Do it.", "prompt_file: p.md", "typed_input: true"] {
        let (key, value) = line.split_once(": ").unwrap();
        let column = 4 + key.len() + 3;
        assert_eq!(
            one(&format!("uses: review-code\n{line}")),
            (
                "INVALID_VALUE",
                format!("stages.check.{key}"),
                (13, column, 13, column + value.len())
            ),
            "{line}"
        );
    }
}

/// `parallel` is a key of slice 6, which this build skips, so it is not supported rather than refused for the kind.
#[test]
fn parallel_on_a_uses_stage_is_not_supported_by_this_build() {
    let checked = check(&wf("uses: review-code\nparallel: stop"));
    assert_eq!(codes(&checked), ["NOT_SUPPORTED_BY_THIS_BUILD"]);
}

#[test]
fn outcome_outputs_and_done_when_are_clean_on_a_uses_stage() {
    let checked = check(&wf(
        "uses: review-code\noutcome: A review.\noutputs: { review: REVIEW.md }\ndone_when: [a]",
    ));
    assert_eq!(checked.diagnostics, vec![]);
    let workflow = checked.workflow.expect("valid");
    let stage = &workflow.stages[1];
    assert_eq!(stage.outcome.as_deref(), Some("A review."));
    assert_eq!(
        stage.outputs,
        [("review".to_string(), "REVIEW.md".to_string())]
    );
    assert_eq!(stage.done_when, ["a"]);
}

#[test]
fn the_stage_prompt_lists_a_uses_stage_with_its_target_as_written() {
    let text = format!(
        "{HEAD}  - name: check\n    uses: library/review-code\n  - name: ship\n    uses: ship-it\n"
    )
    .replacen(
        "stages:\n",
        "stages:\n  - name: scope\n    uses: scope-it\n",
        1,
    );
    let workflow = check(&text).workflow.unwrap();
    let prompt = workflow_core::stage_prompt("g", "o", &workflow.stages, 1);
    let path =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/uses-middle-stage.txt");
    if std::env::var_os("UPDATE_GOLDEN").is_some() {
        std::fs::write(&path, &prompt).unwrap();
    }
    assert_eq!(prompt, std::fs::read_to_string(&path).unwrap());
}

#[test]
fn the_view_of_a_uses_stage_has_its_kind_and_value_and_no_agent() {
    let text = wf("uses: library/review-code");
    let workflow = check(&text).workflow.expect("valid");
    let view = workflow_core::view::workflow_view(&workflow, &text);
    let stages = view.get("stages").and_then(|s| s.as_array()).unwrap();
    let stage = &stages[1];
    assert_eq!(stage.get("kind").and_then(|k| k.as_str()), Some("uses"));
    assert_eq!(
        stage.get("uses").and_then(|k| k.as_str()),
        Some("library/review-code")
    );
    assert!(stage.get("agent").is_none(), "{}", view.compact());
}

#[test]
fn the_view_and_flow_show_carry_with_as_written_in_the_order_of_the_file() {
    // `target` comes before `depth`, so a map in name order would differ.
    let text = wf("uses: review-code\nwith:\n  target: '{run.goal}'\n  depth: shallow");
    let workflow = check(&text).workflow.expect("valid");
    let view = workflow_core::view::workflow_view(&workflow, &text);
    for json in [view, workflow.to_json()] {
        let stage = &json.get("stages").and_then(|s| s.as_array()).unwrap()[1];
        let with = stage.get("with").map(|w| w.compact());
        assert_eq!(
            with.as_deref(),
            Some(r#"{"target":"{run.goal}","depth":"shallow"}"#)
        );
    }
}

/// A catalog that records the agent ids it is asked for and finds an ambiguous definition for each.
struct Asked(std::cell::RefCell<Vec<String>>);

impl workflow_core::ports::AgentCatalog for Asked {
    fn definitions(&self, agent: &str) -> Vec<workflow_core::ports::AgentDefinition> {
        use workflow_core::ports::{AgentDefinition, AgentTools, Placement, Runner};
        self.0.borrow_mut().push(agent.to_string());
        vec![AgentDefinition {
            runner: Runner::Claude,
            placement: Placement::Project,
            tools: AgentTools::Unknown("two files declare it".into()),
            also_sets: Vec::new(),
            file: format!(".claude/agents/{agent}.md"),
            ambiguous: true,
        }]
    }
}

#[test]
fn the_ambiguity_check_asks_for_no_agent_of_a_uses_stage() {
    let workflow = check(&wf("uses: review-code")).workflow.expect("valid");
    let catalog = Asked(Default::default());
    let found = workflow_core::trust::ambiguous_agents(&workflow, &catalog);
    assert_eq!(*catalog.0.borrow(), ["k-developer"]);
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].agent, "k-developer");
}

#[test]
fn the_trust_summary_lists_no_agent_for_a_uses_stage() {
    use workflow_core::trust::{render_summary, SummaryInput};
    let checked = check(&wf("uses: review-code"));
    let workflow = checked.workflow.as_ref().expect("valid");
    let hash = checked.trust_inputs.hash(&[]);
    let catalog = Asked(Default::default());
    let text = render_summary(&SummaryInput {
        name: "t",
        path: ".konductor/workflows/t.yml",
        hash: &hash,
        workflow,
        inputs: &checked.trust_inputs,
        config: &[],
        catalog: &catalog,
        show_agents: true,
    });
    assert_eq!(*catalog.0.borrow(), ["k-developer"]);
    assert!(
        text.contains("Agents the stages run as:\n  k-developer\n"),
        "{text}"
    );
    assert!(!text.contains("\n  \n"), "{text}");
}

/// A source that counts what the check asks it for.
#[derive(Default)]
struct Counting(std::cell::Cell<usize>);

impl workflow_core::WorkflowSource for Counting {
    fn workflow_bytes(&self, _: &str) -> Option<Vec<u8>> {
        self.0.set(self.0.get() + 1);
        None
    }
    fn prompt_file_bytes(&self, _: &str) -> Option<Vec<u8>> {
        self.0.set(self.0.get() + 1);
        None
    }
}

#[test]
fn the_check_reads_no_file_for_a_uses_stage_and_its_trust_input_is_the_workflow_bytes_alone() {
    // The hashed input is the workflow bytes and its prompt files; a `uses` stage has no prompt, so the check reads no
    // file for it and the input has no frame of its own for it.
    let text = wf("uses: review-code");
    let source = Counting::default();
    let checked = workflow_core::check_text("t", &text, &source, None);
    assert_eq!(checked.diagnostics, vec![]);
    assert_eq!(source.0.get(), 0);
    assert_eq!(
        checked.trust_inputs,
        workflow_core::trust::TrustInputs::new(text.into_bytes(), Default::default())
    );
}

/// A resolver over workflows held in memory, by `uses` value, from any place. It counts the times it is asked.
#[derive(Default)]
struct Workflows {
    texts: std::collections::BTreeMap<String, String>,
    asked: std::cell::Cell<usize>,
    /// The prompt files read through the sources it gives, one for each check of a workflow that names one.
    prompts_read: std::rc::Rc<std::cell::Cell<usize>>,
}

/// The source of a found workflow: every prompt file reads as a short text, and each read is counted.
struct Prompts(std::rc::Rc<std::cell::Cell<usize>>);

impl workflow_core::WorkflowSource for Prompts {
    fn workflow_bytes(&self, _: &str) -> Option<Vec<u8>> {
        None
    }
    fn prompt_file_bytes(&self, _: &str) -> Option<Vec<u8>> {
        self.0.set(self.0.get() + 1);
        Some(b"Review it.\n".to_vec())
    }
}

impl workflow_core::Resolver for Workflows {
    fn reads_files(&self) -> bool {
        true
    }

    fn resolve(&self, _: workflow_core::Place, uses: &str) -> workflow_core::Resolution {
        self.asked.set(self.asked.get() + 1);
        assert!(self.asked.get() <= 200, "more than 200 lookups");
        let found = self.texts.get(uses).map(|text| workflow_core::Resolved {
            place: workflow_core::Place::Project,
            bytes: text.clone().into_bytes(),
            source: Box::new(Prompts(self.prompts_read.clone())),
        });
        workflow_core::Resolution {
            found,
            skipped: Vec::new(),
        }
    }
}

fn reached(text: &str, workflows: &Workflows) -> workflow_core::Checked {
    let reach = workflow_core::Reach {
        resolver: workflows,
        place: workflow_core::Place::Project,
    };
    workflow_core::check_text("t", text, &MemorySource::default(), Some(reach))
}

#[test]
fn a_used_workflow_with_an_error_names_it_and_its_first_error_and_no_value() {
    let mut workflows = Workflows::default();
    let broken = "format: konductor/1\nversion: 0.1.0\nintent:\n  outcome: Review.\nstages:\n  - name: inner\n    agent: SECRET-VALUE\n    prompt: 5\n";
    workflows.texts.insert("review-code".into(), broken.into());
    let checked = reached(&wf("uses: review-code"), &workflows);
    let d = only(&checked);
    assert_eq!(
        (d.code.as_str(), d.path.as_str()),
        ("USES_TARGET_INVALID", "stages.check.uses")
    );
    assert_eq!(
        d.message,
        "The used workflow `review-code` does not check clean: its first error is INVALID_NAME at line 7."
    );
    assert!(!d.message.contains("SECRET"), "{}", d.message);
}

#[test]
fn a_used_workflow_reached_twice_is_read_and_checked_once() {
    let mut workflows = Workflows::default();
    // Its check reads its prompt file, so the count of reads is the count of its checks.
    let clean = "format: konductor/1\nversion: 0.1.0\nintent:\n  outcome: Review.\nstages:\n  - name: inner\n    agent: k-developer\n    prompt_file: review.md\n";
    workflows.texts.insert("review-code".into(), clean.into());
    let text = format!(
        "{}  - name: again\n    uses: review-code\n",
        wf("uses: review-code")
    );
    let checked = reached(&text, &workflows);
    assert_eq!(checked.diagnostics, vec![]);
    assert_eq!(workflows.asked.get(), 1);
    assert_eq!(workflows.prompts_read.get(), 1);
}

#[test]
fn a_name_that_no_workflow_has_is_a_missing_target() {
    let checked = reached(&wf("uses: review-code"), &Workflows::default());
    let d = only(&checked);
    assert_eq!(
        (d.code.as_str(), place(d)),
        ("USES_TARGET_MISSING", (12, 11, 12, 22))
    );
}

/// A workflow whose stages `a` and `b` both use `next`, or that has no `uses` stage when `next` is empty.
fn using_twice(next: &str) -> String {
    let stages = if next.is_empty() {
        "  - name: a\n    agent: k-developer\n".to_string()
    } else {
        format!("  - name: a\n    uses: {next}\n  - name: b\n    uses: {next}\n")
    };
    format!(
        "format: konductor/1\nversion: 0.1.0\nintent:\n  outcome: Pass it on.\nstages:\n{stages}"
    )
}

#[test]
fn a_chain_of_40_workflows_that_each_use_the_next_twice_is_walked_once_and_too_deep() {
    // The check runs on a thread, so a walk or a depth that repeats fails the test in ten seconds instead of hanging it.
    let (done, answer) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut workflows = Workflows::default();
        for n in 0..40 {
            let next = if n == 39 {
                String::new()
            } else {
                format!("w{}", n + 1)
            };
            workflows.texts.insert(format!("w{n}"), using_twice(&next));
        }
        let checked = reached(&wf("uses: w0"), &workflows);
        let codes: Vec<String> = checked
            .diagnostics
            .iter()
            .map(|d| d.path.clone() + " " + d.code.as_str())
            .collect();
        done.send((codes, workflows.asked.get())).unwrap();
    });
    let answer = answer.recv_timeout(std::time::Duration::from_secs(10));
    // One lookup for each `uses` value: `w0` from the checked file and the next one from each workflow.
    let expected = vec!["stages.check.uses USES_TOO_DEEP".to_string()];
    assert_eq!(answer.expect("the check returns"), (expected, 40));
}

#[test]
fn a_used_workflow_that_uses_the_checked_file_is_a_cycle_whatever_the_resolver_finds_for_it() {
    let mut workflows = Workflows::default();
    workflows.texts.insert("x".into(), using_twice("t"));
    // The resolver's own text for the checked file has no `uses` stage, as a saved file before an edit would.
    workflows.texts.insert("t".into(), using_twice(""));
    let checked = reached(&wf("uses: x"), &workflows);
    let d = only(&checked);
    assert_eq!(
        (d.code.as_str(), d.path.as_str()),
        ("USES_CYCLE", "stages.check.uses")
    );
}

#[test]
fn a_cycle_beside_a_broken_with_entry_reports_both() {
    let mut workflows = Workflows::default();
    workflows.texts.insert("loop".into(), using_twice("loop"));
    // The value and the key of an entry share its path, so the place tells them apart.
    for (with, code, path, at) in [
        (
            "with: { target: \"a\\nb\" }",
            "INVALID_VALUE",
            "stages.check.with.target",
            (13, 21, 13, 27),
        ),
        (
            "with: { Target: a }",
            "INVALID_NAME",
            "stages.check.with.Target",
            (13, 13, 13, 19),
        ),
    ] {
        let checked = reached(&wf(&format!("uses: loop\n{with}")), &workflows);
        let found: Vec<(&str, &str)> = checked
            .diagnostics
            .iter()
            .map(|d| (d.code.as_str(), d.path.as_str()))
            .collect();
        assert_eq!(
            found,
            [("USES_CYCLE", "stages.check.uses"), (code, path)],
            "{with}"
        );
        assert_eq!(place(&checked.diagnostics[1]), at, "{with}");
    }
}

#[test]
fn a_used_workflow_is_checked_through_the_resolver_so_its_own_missing_target_makes_it_invalid() {
    let mut workflows = Workflows::default();
    workflows.texts.insert("x".into(), using_twice("y"));
    let checked = reached(&wf("uses: x"), &workflows);
    let d = only(&checked);
    assert_eq!(
        (d.code.as_str(), d.path.as_str()),
        ("USES_TARGET_INVALID", "stages.check.uses")
    );
    assert!(
        d.message.contains("USES_TARGET_MISSING at line 7"),
        "{}",
        d.message
    );
}

#[test]
fn a_uses_value_beside_another_kind_key_is_no_step_of_the_walk() {
    let mut workflows = Workflows::default();
    let ambiguous = using_twice("").replace(
        "    agent: k-developer\n",
        "    agent: k-developer\n    uses: t\n",
    );
    workflows.texts.insert("x".into(), ambiguous);
    // `t` is the checked file, so a walk that took the step would find a cycle.
    workflows.texts.insert("t".into(), using_twice(""));
    let checked = reached(&wf("uses: x"), &workflows);
    let d = only(&checked);
    assert_eq!(
        (d.code.as_str(), d.path.as_str()),
        ("USES_TARGET_INVALID", "stages.check.uses")
    );
    assert!(d.message.contains("STAGE_KIND_AMBIGUOUS"), "{}", d.message);
}

/// The params of the child run of the stage `check` of `parent_text`, which uses `child_text`, for a parent run with
/// `given`.
fn child_params_of(
    parent_text: &str,
    child_text: &str,
    given: &[(&str, &str)],
) -> std::collections::BTreeMap<String, String> {
    let parent = check(parent_text)
        .workflow
        .expect("the parent checks clean");
    let child = check(child_text).workflow.expect("the child checks clean");
    let given = given
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
    workflow_core::model::child_params(&parent.stages[1], &child, &given, &Default::default())
}

const CHILD_WITH_P: &str = "format: konductor/1\nversion: 0.1.0\nintent:\n  outcome: Take p.\nparams:\n  p: { default: src/ }\nstages:\n  - name: work\n    agent: k-developer\n";

#[test]
fn a_same_name_parent_param_with_no_with_entry_passes_its_value() {
    let parent = wf("uses: child").replace("stages:\n", "params:\n  p: {}\nstages:\n");
    let params = child_params_of(
        &parent,
        CHILD_WITH_P,
        &[("goal", "Ship it."), ("p", "given/")],
    );
    let expected =
        [("goal", "Ship it."), ("p", "given/")].map(|(k, v)| (k.to_string(), v.to_string()));
    assert_eq!(params, expected.into_iter().collect());
}

#[test]
fn a_parent_param_left_to_its_default_passes_that_default() {
    let parent =
        wf("uses: child").replace("stages:\n", "params:\n  p: { default: lib/ }\nstages:\n");
    let parent = check(&parent).workflow.expect("the parent checks clean");
    let child = check(CHILD_WITH_P)
        .workflow
        .expect("the child checks clean");
    let stage = parent.stages[1].clone();
    let prepared = workflow_core::runner::prepare(parent, Some("Ship it."), &Default::default())
        .expect("the parent run prepares");
    let params =
        workflow_core::model::child_params(&stage, &child, &prepared.params, &Default::default());
    assert_eq!(
        params.get("p").map(String::as_str),
        Some("lib/"),
        "{params:?}"
    );
}

#[test]
fn an_unset_optional_parent_param_leaves_the_child_default_in_force() {
    let parent = wf("uses: child").replace(
        "stages:\n",
        "params:\n  p: { description: Optional. }\nstages:\n",
    );
    let params = child_params_of(&parent, CHILD_WITH_P, &[("goal", "Ship it.")]);
    assert_eq!(params.get("p"), None, "{params:?}");
}

#[test]
fn a_with_entry_wins_renders_as_a_prompt_does_and_an_undeclared_parent_param_is_not_passed() {
    let parent = wf("uses: child\nwith: { p: '{run.q}', r: '{write.code}' }")
        .replace(
            "    agent: k-developer\n",
            "    agent: k-developer\n    outputs: { code: src/feature.py }\n",
        )
        .replace("stages:\n", "params:\n  p: {}\n  q: {}\n  s: {}\nstages:\n");
    let child = CHILD_WITH_P.replace("p: { default: src/ }", "p: {}\n  r: {}");
    let parent = check(&parent).workflow.expect("the parent checks clean");
    let child = check(&child).workflow.expect("the child checks clean");
    // `p` is given by the parent and `q` is not: `{run.q}` renders as the empty string, which `with` gives `p`. `s`
    // is given but the child does not declare it, so it is not passed.
    let given = [("goal", "Ship it."), ("p", "lib/"), ("s", "v")]
        .map(|(k, v)| (k.to_string(), v.to_string()));
    let outputs = [(
        ("write".to_string(), "code".to_string()),
        "src/feature.py".to_string(),
    )];
    let params = workflow_core::model::child_params(
        &parent.stages[1],
        &child,
        &given.into_iter().collect(),
        &outputs.into_iter().collect(),
    );
    let expected = [("goal", "Ship it."), ("p", ""), ("r", "src/feature.py")]
        .map(|(k, v)| (k.to_string(), v.to_string()));
    assert_eq!(params, expected.into_iter().collect());
}

#[test]
fn a_required_child_param_with_no_source_is_named_in_the_message() {
    let mut workflows = Workflows::default();
    let child = CHILD_WITH_P.replace("p: { default: src/ }", "target: { required: true }");
    workflows.texts.insert("child".into(), child);
    let checked = reached(&wf("uses: child"), &workflows);
    let d = only(&checked);
    assert_eq!(
        (d.code.as_str(), d.path.as_str()),
        ("INVALID_VALUE", "stages.check.uses")
    );
    assert!(d.message.contains("`target`"), "{}", d.message);
}

#[test]
fn in_a_file_whose_params_have_an_error_a_declared_param_counts_as_a_source_and_an_undeclared_one_does_not(
) {
    let mut workflows = Workflows::default();
    let requires = |name: &str| {
        CHILD_WITH_P.replace(
            "p: { default: src/ }",
            &format!("{name}: {{ required: true }}"),
        )
    };
    workflows.texts.insert("child".into(), requires("p"));
    workflows.texts.insert("other".into(), requires("q"));
    let params = "params:\n  p: { required: 5 }\nstages:\n";
    let text = format!("{}  - name: again\n    uses: other\n", wf("uses: child"))
        .replace("stages:\n", params);
    let checked = reached(&text, &workflows);
    let found: Vec<(&str, &str)> = checked
        .diagnostics
        .iter()
        .map(|d| (d.code.as_str(), d.path.as_str()))
        .collect();
    assert_eq!(
        found,
        [
            ("WRONG_TYPE", "params.p.required"),
            ("INVALID_VALUE", "stages.again.uses")
        ]
    );
}

/// A used workflow whose worst case is `passes` agent sessions: five agent stages in a body of `passes / 5` passes.
fn worst_case_of(passes: usize) -> String {
    let mut text =
        "format: konductor/1\nversion: 0.1.0\nintent:\n  outcome: Work.\nstages:\n".to_string();
    for i in 1..=5 {
        text.push_str(&format!("  - name: s{i}\n    agent: k-developer\n"));
    }
    text.push_str(&format!(
        "    on_fail: s1\n    max_iterations: {}\n",
        passes / 5
    ));
    text
}

#[test]
fn a_uses_tail_whose_loop_has_a_diagnostic_counts_its_worst_case_once() {
    let tail = "uses: big\non_fail: nowhere\nmax_iterations: 3";
    let mut workflows = Workflows::default();
    // Once, 40 and `write` make 41; three times would be 121.
    workflows.texts.insert("big".into(), worst_case_of(40));
    assert_eq!(
        codes(&reached(&wf(tail), &workflows)),
        ["LOOP_TARGET_INVALID"]
    );
    // Once, 100 and `write` make 101, so the child is counted. The `uses` value comes before `on_fail`.
    workflows.texts.insert("big".into(), worst_case_of(100));
    assert_eq!(
        codes(&reached(&wf(tail), &workflows)),
        ["LOOP_TOO_LONG", "LOOP_TARGET_INVALID"]
    );
}

#[test]
fn a_uses_tail_that_counts_its_child_loses_to_its_own_loop_as_the_place_of_loop_too_long() {
    let mut workflows = Workflows::default();
    // `write` 1, then `check` 30 for each of 3 passes, then 10 agent stages: 101, crossed at `a10`, in no body.
    workflows.texts.insert("big".into(), worst_case_of(30));
    let mut text = wf("uses: big\non_fail: check\nmax_iterations: 3");
    for i in 1..=10 {
        text.push_str(&format!("  - name: a{i}\n    agent: k-developer\n"));
    }
    let checked = reached(&text, &workflows);
    let d = only(&checked);
    assert_eq!(
        (d.code.as_str(), d.path.as_str()),
        ("LOOP_TOO_LONG", "stages.check.on_fail")
    );
}
