// SPDX-License-Identifier: Apache-2.0
//! Helpers shared by the tests of the core.
#![allow(dead_code)]

use std::collections::BTreeMap;

use workflow_core::source_map::SourceMap;
use workflow_core::yaml::{load, Node};
use workflow_core::{check_text, Checked, Diagnostic, WorkflowSource};

/// A project with no files, for a run whose stages declare no outputs, and for one whose outputs are all missing.
pub struct NoFiles;

impl workflow_core::ports::ProjectFiles for NoFiles {
    fn probe(&mut self, _: &str, _: u64) -> workflow_core::ports::Probe {
        workflow_core::ports::Probe::Absent
    }
}

/// A source that holds its files in memory.
#[derive(Default)]
pub struct MemorySource {
    pub files: BTreeMap<String, Vec<u8>>,
}

impl MemorySource {
    pub fn with(path: &str, bytes: &[u8]) -> MemorySource {
        let mut source = MemorySource::default();
        source.files.insert(path.to_string(), bytes.to_vec());
        source
    }
}

impl WorkflowSource for MemorySource {
    fn workflow_bytes(&self, name: &str) -> Option<Vec<u8>> {
        self.files.get(&format!("{name}.yml")).cloned()
    }

    fn prompt_file_bytes(&self, path: &str) -> Option<Vec<u8>> {
        self.files.get(path).cloned()
    }
}

/// A workflow that passes every check, named `t`.
pub const VALID: &str = "format: konductor/1
version: 0.1.0
intent:
  outcome: Do it.
stages:
  - name: plan
    agent: k-architect
";

pub fn check(text: &str) -> Checked {
    check_text("t", text, &MemorySource::default(), None)
}

pub fn check_with(text: &str, source: &MemorySource) -> Checked {
    check_text("t", text, source, None)
}

pub fn codes(checked: &Checked) -> Vec<&'static str> {
    checked
        .diagnostics
        .iter()
        .map(|d| d.code.as_str())
        .collect()
}

/// The single diagnostic of a check, which must have exactly one.
pub fn only(checked: &Checked) -> &Diagnostic {
    assert_eq!(
        checked.diagnostics.len(),
        1,
        "expected one diagnostic, got {:#?}",
        checked.diagnostics
    );
    &checked.diagnostics[0]
}

/// `(line, column, end_line, end_column)` of a diagnostic.
pub fn place(d: &Diagnostic) -> (usize, usize, usize, usize) {
    (d.line, d.column, d.end_line, d.end_column)
}

fn entry<'a>(node: &'a Node, key: &str) -> Option<&'a Node> {
    let Node::Map(map) = node else { return None };
    map.entries
        .iter()
        .find(|entry| entry.key.text == key && !entry.duplicate)
        .map(|entry| &entry.value)
}

fn scalar(node: Option<&Node>) -> Option<&str> {
    match node {
        Some(Node::Scalar(scalar)) => Some(scalar.text.as_str()),
        _ => None,
    }
}

fn scalars(node: Option<&Node>) -> Vec<String> {
    match node {
        Some(Node::Seq(items)) => items
            .items
            .iter()
            .filter_map(|item| scalar(Some(item)).map(str::to_string))
            .collect(),
        _ => Vec::new(),
    }
}

fn root_of(text: &str) -> Node {
    let map = SourceMap::new(text);
    load(text, &map).root.expect("the workflow has a root node")
}

/// The check ids a stage of a workflow file names in its `done_when`, read with the YAML loader.
pub fn done_when_of(text: &str, stage: &str) -> Vec<String> {
    let root = root_of(text);
    let Some(Node::Seq(stages)) = entry(&root, "stages") else {
        panic!("`stages` is a list")
    };
    let stage_node = stages
        .items
        .iter()
        .find(|item| scalar(entry(item, "name")) == Some(stage))
        .unwrap_or_else(|| panic!("the workflow has no stage {stage}"));
    scalars(entry(stage_node, "done_when"))
}

/// The argv of the `intent.accept` check `id` of a workflow file, read with the YAML loader.
pub fn accept_run_of(text: &str, id: &str) -> Vec<String> {
    let root = root_of(text);
    let intent = entry(&root, "intent").expect("the workflow declares an intent");
    let Some(Node::Seq(accept)) = entry(intent, "accept") else {
        panic!("`accept` is a list")
    };
    let check = accept
        .items
        .iter()
        .find(|check| scalar(entry(check, "id")) == Some(id))
        .unwrap_or_else(|| panic!("the workflow declares the check {id}"));
    scalars(entry(check, "run"))
}

/// A workflow file's leading comment block as one line of prose, so a phrase can be looked for without depending on
/// where its comment lines happen to wrap.
pub fn header_prose(text: &str) -> String {
    text.lines()
        .take_while(|line| line.starts_with('#'))
        .flat_map(|line| line.trim_start_matches('#').split_whitespace())
        .collect::<Vec<&str>>()
        .join(" ")
}
