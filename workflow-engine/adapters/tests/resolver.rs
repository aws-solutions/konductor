// SPDX-License-Identifier: Apache-2.0
//! The resolver of the `uses` stages: where a name resolves and which file it finds (spec: "Reuse keys").

mod common;

use common::{TempDir, WORKFLOWS};
use workflow_adapters::{Library, Lookup, Row};
use workflow_core::{Place, Resolver};

/// A test-only Library: `plan` has a text and `later` is a planned row.
fn table() -> Library {
    let row = |stem: &str, text: Option<&str>| Row {
        stem: stem.to_string(),
        title: "A title".to_string(),
        summary: "A summary.".to_string(),
        waits: text.is_none().then(|| "It waits.".to_string()),
        text: text.map(str::to_string),
    };
    Library::from_rows(vec![row("plan", Some("shipped")), row("later", None)]).expect("table")
}

/// The place found for each `uses` value from `from`, or `None` when nothing is found.
fn places(lookup: &Lookup, from: Place, names: &[&str]) -> Vec<Option<Place>> {
    names
        .iter()
        .map(|name| lookup.resolve(from, name).target().map(|found| found.place))
        .collect()
}

/// A project folder with `p.yml` and `x.yml`, and a home folder with `u.yml` and `x.yml`.
fn folders() -> (TempDir, TempDir) {
    let (project, home) = (TempDir::new("project"), TempDir::new("home"));
    project.write(&format!("{WORKFLOWS}/p.yml"), b"project");
    project.write(&format!("{WORKFLOWS}/x.yml"), b"project x");
    home.write(&format!("{WORKFLOWS}/u.yml"), b"user");
    home.write(&format!("{WORKFLOWS}/x.yml"), b"user x");
    (project, home)
}

#[test]
fn a_project_file_reaches_project_user_and_shipped_workflows() {
    let (project, home) = folders();
    let table = table();
    let lookup = Lookup::new(project.path(), Some(home.path())).with_shipped(&table);
    let found = places(&lookup, Place::Project, &["p", "u", "plan"]);
    assert_eq!(
        found,
        [
            Some(Place::Project),
            Some(Place::User),
            Some(Place::Shipped)
        ]
    );
    let p = lookup.resolve(Place::Project, "p");
    assert_eq!(p.target().expect("found").bytes, b"project");
}

#[test]
fn a_library_name_is_always_the_shipped_workflow() {
    let (project, home) = folders();
    project.write(&format!("{WORKFLOWS}/plan.yml"), b"project plan");
    home.write(&format!("{WORKFLOWS}/plan.yml"), b"user plan");
    let table = table();
    let lookup = Lookup::new(project.path(), Some(home.path())).with_shipped(&table);
    let resolution = lookup.resolve(Place::Project, "library/plan");
    let found = resolution.target().expect("found");
    assert_eq!(
        (found.place, &found.bytes[..]),
        (Place::Shipped, &b"shipped"[..])
    );
}

#[test]
fn a_user_file_reaches_user_and_shipped_workflows_and_no_project_one() {
    let (project, home) = folders();
    let table = table();
    let lookup = Lookup::new(project.path(), Some(home.path())).with_shipped(&table);
    let found = places(&lookup, Place::User, &["p", "u", "x", "plan"]);
    assert_eq!(
        found,
        [
            None,
            Some(Place::User),
            Some(Place::User),
            Some(Place::Shipped)
        ]
    );
}

#[test]
fn a_shipped_file_reaches_a_library_name_and_no_bare_value() {
    let (project, home) = folders();
    let table = table();
    let lookup = Lookup::new(project.path(), Some(home.path())).with_shipped(&table);
    let found = places(&lookup, Place::Shipped, &["library/plan", "plan", "p", "u"]);
    assert_eq!(found, [Some(Place::Shipped), None, None, None]);
}

#[test]
fn a_lookup_with_no_project_reaches_user_and_shipped_workflows_only() {
    let (_project, home) = folders();
    let table = table();
    let lookup = Lookup::without_project(Some(home.path())).with_shipped(&table);
    let found = places(&lookup, Place::Project, &["p", "u", "plan"]);
    assert_eq!(found, [None, Some(Place::User), Some(Place::Shipped)]);
}

#[test]
fn a_skipped_project_file_leaves_the_user_file_to_be_found() {
    let (project, home) = (TempDir::new("project"), TempDir::new("home"));
    project.write(&format!("{WORKFLOWS}/plan.yml"), &[0xff, 0xfe]);
    home.write(&format!("{WORKFLOWS}/plan.yml"), b"user");
    let resolution = Lookup::new(project.path(), Some(home.path())).resolve(Place::Project, "plan");
    assert_eq!(
        resolution.target().map(|found| found.place),
        Some(Place::User)
    );
    assert_eq!(resolution.skipped, [Place::Project]);
}

#[test]
fn a_name_that_matches_no_workflow_or_a_planned_row_finds_nothing() {
    let (project, home) = folders();
    let table = table();
    let lookup = Lookup::new(project.path(), Some(home.path())).with_shipped(&table);
    let found = places(&lookup, Place::Project, &["none", "later", "library/later"]);
    assert_eq!(found, [None, None, None]);
}

#[cfg(unix)]
#[test]
fn a_project_file_that_is_a_link_beside_a_shipped_workflow_finds_nothing() {
    let project = TempDir::new("project");
    project.write("outside.yml", b"x");
    project.mkdir(WORKFLOWS);
    std::os::unix::fs::symlink(
        project.path().join("outside.yml"),
        project.path().join(WORKFLOWS).join("plan.yml"),
    )
    .expect("link");
    let table = table();
    let lookup = Lookup::new(project.path(), None).with_shipped(&table);
    let resolution = lookup.resolve(Place::Project, "plan");
    // The resolver answers the shipped workflow and the skipped file, and the stage uses neither.
    assert_eq!(
        resolution.found.as_ref().map(|f| f.place),
        Some(Place::Shipped)
    );
    assert_eq!(resolution.skipped, [Place::Project]);
    assert!(resolution.target().is_none());
}

#[cfg(feature = "preview-slice-7")]
#[test]
fn a_bare_uses_value_in_a_shipped_workflow_is_a_missing_target() {
    let workflow = "format: konductor/1\nversion: 0.1.0\nintent:\n  outcome: Plan it.\nstages:\n  - name: work\n    agent: k-developer\n";
    let row = |stem: &str| Row {
        stem: stem.to_string(),
        title: "A title".to_string(),
        summary: "A summary.".to_string(),
        waits: None,
        text: Some(workflow.to_string()),
    };
    let table = Library::from_rows(vec![row("plan")]).expect("table");
    let lookup = Lookup::without_project(None).with_shipped(&table);
    let reach = workflow_core::Reach {
        resolver: &lookup,
        place: Place::Shipped,
    };
    for (uses, codes) in [
        ("plan", vec![("USES_TARGET_MISSING", "stages.work.uses")]),
        ("library/plan", vec![]),
    ] {
        let text = workflow.replace("    agent: k-developer", &format!("    uses: {uses}"));
        let source = workflow_adapters::FileSource::empty();
        let checked = workflow_core::check_text("t", &text, &source, Some(reach));
        let found: Vec<(&str, &str)> = checked
            .diagnostics
            .iter()
            .map(|d| (d.code.as_str(), d.path.as_str()))
            .collect();
        assert_eq!(found, codes, "{uses}");
    }
}
