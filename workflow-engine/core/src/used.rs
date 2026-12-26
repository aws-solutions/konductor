// SPDX-License-Identifier: Apache-2.0
//! The workflows that a check reaches through `uses` stages, shared by the checked file and every used workflow under
//! it, so each `uses` value is resolved once from each place and each used workflow, told apart by its place and name,
//! is walked and checked once (spec: "A used workflow checks clean" and "Cycles and depth").

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::rc::Rc;

use crate::check::check_reached;
use crate::diagnostic::Code;
use crate::model::Param;
use crate::resolve::{Place, Reach, Resolver};
use crate::rules::{decode_file, is_name};
use crate::source::WorkflowSource;
use crate::source_map::SourceMap;
use crate::yaml::{load, Node};

/// The most levels of `uses` that a chain has below the checked file.
const MAX_LEVELS_BELOW: usize = 3;

/// A used workflow: its place and its name.
type Workflow = (Place, String);

/// What the walk has learned so far. It is behind an `Rc<RefCell>` that every check of one tree holds.
#[derive(Default)]
pub(crate) struct Used {
    /// What a `uses` value from a place names: a workflow, or the message of `USES_TARGET_MISSING`.
    resolved: BTreeMap<(Place, String), Result<Workflow, String>>,
    /// The text of each workflow found, and where its prompt files are read.
    texts: BTreeMap<Workflow, (String, Rc<dyn WorkflowSource>)>,
    /// Whether each workflow reaches a cycle, or `None` while it is on the path of the walk.
    cycles: BTreeMap<Workflow, Option<bool>>,
    /// The first error of each workflow's own check, by its code and line.
    errors: BTreeMap<Workflow, Option<(Code, usize)>>,
    /// The most levels below each workflow that reaches no cycle.
    depths: BTreeMap<Workflow, usize>,
    /// The params and the worst case of each workflow that checks clean.
    clean: BTreeMap<Workflow, Clean>,
}

/// What a check learns of a used workflow that checks clean.
#[derive(Clone, Default)]
pub(crate) struct Clean {
    /// The params it declares.
    pub(crate) params: BTreeMap<String, Param>,
    /// The most sessions a run of it can start, its own `uses` stages included.
    pub(crate) worst_case: usize,
    /// Whether it, or a workflow it uses at any depth, has a `human_input` stage.
    pub(crate) reaches_input: bool,
    /// Whether it, or a workflow it uses at any depth, has a `human_review` stage.
    pub(crate) reaches_review: bool,
}

pub(crate) type Shared = Rc<RefCell<Used>>;

/// What the check learns of the workflow that a `uses` value names from a file at `reach.place`, when it checks clean, or else its
/// target code and message, in the order of the spec's One `USES_` code bullet: `USES_CYCLE`, else
/// `USES_TARGET_MISSING`, else `USES_TOO_DEEP`, else `USES_TARGET_INVALID`.
pub(crate) fn target(
    shared: &Shared,
    reach: Reach<'_>,
    uses: &str,
) -> Result<Clean, (Code, String)> {
    let found = shared
        .borrow_mut()
        .resolve(reach.resolver, reach.place, uses);
    let workflow = match found {
        Ok(workflow) => workflow,
        Err(message) => return Err((Code::UsesTargetMissing, message)),
    };
    if shared.borrow_mut().reaches_cycle(reach.resolver, &workflow) {
        let message = format!(
            "A path of `uses` from this stage through `{uses}` comes back to a workflow on it."
        );
        return Err((Code::UsesCycle, message));
    }
    let below = shared.borrow_mut().depth(reach.resolver, &workflow);
    if below >= MAX_LEVELS_BELOW {
        let message = format!(
            "`{uses}` has {below} levels of `uses` below it, so the chain through this stage has {}, more than \
             {MAX_LEVELS_BELOW}.",
            below + 1
        );
        return Err((Code::UsesTooDeep, message));
    }
    let Some((code, line)) = first_error(shared, reach.resolver, &workflow) else {
        return Ok(shared
            .borrow()
            .clean
            .get(&workflow)
            .cloned()
            .unwrap_or_default());
    };
    let message = format!(
        "The used workflow `{uses}` does not check clean: its first error is {} at line {line}.",
        code.as_str()
    );
    Err((Code::UsesTargetInvalid, message))
}

/// The first error by position of a used workflow's own check, which reads its own targets through the same walk. It
/// is asked only for a workflow that reaches no cycle.
fn first_error(
    shared: &Shared,
    resolver: &dyn Resolver,
    workflow: &Workflow,
) -> Option<(Code, usize)> {
    if let Some(known) = shared.borrow().errors.get(workflow) {
        return *known;
    }
    // A workflow is marked before its check, so a check that reaches it again returns at once and the checks end.
    shared.borrow_mut().errors.insert(workflow.clone(), None);
    let (text, source) = shared.borrow().texts[workflow].clone();
    let reach = Reach {
        resolver,
        place: workflow.0,
    };
    let (checked, clean) =
        check_reached(&workflow.1, &text, source.as_ref(), reach, shared.clone());
    if checked.workflow.is_some() {
        shared.borrow_mut().clean.insert(workflow.clone(), clean);
    }
    let first = checked
        .diagnostics
        .iter()
        .min_by_key(|d| (d.line, d.column))
        .map(|d| (d.code, d.line));
    shared.borrow_mut().errors.insert(workflow.clone(), first);
    first
}

impl Used {
    /// Puts the workflow `name` at `place` on the path of the walk for good, as the checked file is.
    pub(crate) fn on_path(&mut self, place: Place, name: &str) {
        self.cycles.insert((place, name.to_string()), None);
    }

    fn resolve(
        &mut self,
        resolver: &dyn Resolver,
        from: Place,
        uses: &str,
    ) -> Result<Workflow, String> {
        let key = (from, uses.to_string());
        if let Some(known) = self.resolved.get(&key) {
            return known.clone();
        }
        let name = uses.strip_prefix("library/").unwrap_or(uses);
        let resolution = resolver.resolve(from, uses);
        let usable = resolution.target().is_some();
        let found_any = resolution.found.is_some();
        let found = match resolution.found.filter(|_| usable) {
            None => Err(match (found_any, resolution.skipped.first()) {
                (true, Some(place)) => format!(
                    "The {} file `{name}.yml` is passed over by the file rules, and a built-in workflow has the same \
                     name. Fix the file, or write `library/{name}`.",
                    place_name(*place)
                ),
                _ if from == Place::Shipped && name == uses => format!(
                    "A built-in workflow names another one as `library/<name>`, so `{uses}` names no workflow."
                ),
                _ => format!("`uses` names `{uses}`, and this file reaches no workflow of that name."),
            }),
            Some(target) => {
                match decode_file(target.bytes) {
                    None => Err(format!("The used workflow `{uses}` is passed over by the file rules.")),
                    Some(text) => {
                        let workflow = (target.place, name.to_string());
                        let source: Rc<dyn WorkflowSource> = target.source.into();
                        self.texts.entry(workflow.clone()).or_insert((text, source));
                        Ok(workflow)
                    }
                }
            }
        };
        self.resolved.insert(key, found.clone());
        found
    }

    /// The most levels of `uses` below a workflow that reaches no cycle: one for each step to a target that resolves.
    /// It depends on the workflow alone, so it is found once.
    fn depth(&mut self, resolver: &dyn Resolver, workflow: &Workflow) -> usize {
        if let Some(known) = self.depths.get(workflow) {
            return *known;
        }
        let mut most = 0;
        for uses in uses_values(&self.texts[workflow].0) {
            if let Ok(next) = self.resolve(resolver, workflow.0, &uses) {
                most = most.max(1 + self.depth(resolver, &next));
            }
        }
        self.depths.insert(workflow.clone(), most);
        most
    }

    /// Whether a path of `uses` from `workflow` comes back to a workflow on it. A workflow on the path of the walk is
    /// `None`, so reaching it again is a cycle.
    fn reaches_cycle(&mut self, resolver: &dyn Resolver, workflow: &Workflow) -> bool {
        match self.cycles.get(workflow) {
            Some(None) => return true,
            Some(Some(known)) => return *known,
            None => {}
        }
        self.cycles.insert(workflow.clone(), None);
        let mut found = false;
        for uses in uses_values(&self.texts[workflow].0) {
            if let Ok(next) = self.resolve(resolver, workflow.0, &uses) {
                found |= self.reaches_cycle(resolver, &next);
            }
        }
        self.cycles.insert(workflow.clone(), Some(found));
        found
    }
}

/// The `uses` values of a workflow text that are valid, in the order of its stages, read whether or not the text
/// checks clean, so a cycle through a broken workflow is found. A stage that also has another kind key is that kind,
/// as the check reads it, so its `uses` is not a step. This list should hold every value that `read_uses` resolves, so
/// that a cycle is reported as `USES_CYCLE`.
fn uses_values(text: &str) -> Vec<String> {
    let map = SourceMap::new(text);
    let Some(Node::Map(root)) = load(text, &map).root else {
        return Vec::new();
    };
    let stages = root.entries.iter().find(|e| e.key.text == "stages");
    let Some(Node::Seq(stages)) = stages.map(|e| &e.value) else {
        return Vec::new();
    };
    stages
        .items
        .iter()
        .filter_map(|stage| match stage {
            Node::Map(stage) => {
                let other = ["agent", "human_review", "human_input"];
                let kind = |e: &&crate::yaml::Entry| other.contains(&e.key.text.as_str());
                let entries = || stage.entries.iter().filter(|e| !e.duplicate);
                entries()
                    .find(kind)
                    .is_none()
                    .then(|| entries().find(|e| e.key.text == "uses"))?
            }
            _ => None,
        })
        .filter_map(|entry| match &entry.value {
            Node::Scalar(scalar) if scalar.is_string() => Some(scalar.text.clone()),
            _ => None,
        })
        .filter(|uses| is_name(uses.strip_prefix("library/").unwrap_or(uses)))
        .collect()
}

/// How a message names a place.
fn place_name(place: Place) -> &'static str {
    match place {
        Place::Project => "project",
        Place::User => "user",
        Place::Shipped => "built-in",
    }
}
