// SPDX-License-Identifier: Apache-2.0
//! A bare name resolves to the project file, then the user file, then the workflow built into the binary.

mod common;

use common::{TempDir, WORKFLOWS};
use workflow_adapters::repo_config::MAX_ENTRIES;
use workflow_adapters::{Library, Lookup, Row, Scope, ShippedName, Skip, Skipped};
use workflow_core::WorkflowSource;

/// A table with one workflow that has a text and one that has none.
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

#[test]
fn the_project_file_wins_over_the_user_file() {
    let project = TempDir::new("project");
    let home = TempDir::new("home");
    project.write(&format!("{WORKFLOWS}/plan.yml"), b"project");
    home.write(&format!("{WORKFLOWS}/plan.yml"), b"user");
    let found = Lookup::new(project.path(), Some(home.path()))
        .find("plan")
        .found
        .expect("found");
    assert_eq!(found.scope, Scope::Project);
    assert_eq!(found.text, "project");
}

#[test]
fn the_user_file_is_used_when_the_project_has_none() {
    let project = TempDir::new("project");
    let home = TempDir::new("home");
    home.write(&format!("{WORKFLOWS}/plan.yml"), b"user");
    home.write(&format!("{WORKFLOWS}/plan.md"), b"user prompt");
    let found = Lookup::new(project.path(), Some(home.path()))
        .find("plan")
        .found
        .expect("found");
    assert_eq!(found.scope, Scope::User);
    assert_eq!(found.text, "user");
    // Its prompt files come from its own folder.
    assert_eq!(
        found.source.prompt_file_bytes("plan.md").as_deref(),
        Some(&b"user prompt"[..])
    );
}

#[test]
fn a_project_prompt_file_is_read_from_the_project_folder_only() {
    let project = TempDir::new("project");
    let home = TempDir::new("home");
    project.write(&format!("{WORKFLOWS}/plan.yml"), b"project");
    home.write(&format!("{WORKFLOWS}/plan.md"), b"user prompt");
    let found = Lookup::new(project.path(), Some(home.path()))
        .find("plan")
        .found
        .expect("found");
    assert_eq!(found.source.prompt_file_bytes("plan.md"), None);
}

#[test]
fn nothing_is_found_when_neither_folder_has_the_name() {
    let project = TempDir::new("project");
    let home = TempDir::new("home");
    assert!(Lookup::new(project.path(), Some(home.path()))
        .find("plan")
        .found
        .is_none());
    assert!(Lookup::new(project.path(), None)
        .find("plan")
        .found
        .is_none());
}

#[test]
fn a_project_file_that_is_treated_as_not_there_does_not_hide_the_user_file() {
    let project = TempDir::new("project");
    let home = TempDir::new("home");
    project.write(&format!("{WORKFLOWS}/plan.yml"), &vec![b'a'; 262_145]);
    home.write(&format!("{WORKFLOWS}/plan.yml"), b"user");
    let found = Lookup::new(project.path(), Some(home.path()))
        .find("plan")
        .found
        .expect("found");
    assert_eq!(found.scope, Scope::User);
}

#[test]
fn lookup_order_is_project_user_shipped() {
    let project = TempDir::new("project");
    let home = TempDir::new("home");
    let table = table();
    let lookup = || Lookup::new(project.path(), Some(home.path())).with_shipped(&table);

    let found = lookup().find("plan").found.expect("shipped");
    assert_eq!(found.scope, Scope::Shipped);
    assert_eq!(found.text, "shipped");

    home.write(&format!("{WORKFLOWS}/plan.yml"), b"user");
    let found = lookup().find("plan").found.expect("user");
    assert_eq!((found.scope, found.text.as_str()), (Scope::User, "user"));

    project.write(&format!("{WORKFLOWS}/plan.yml"), b"project");
    let found = lookup().find("plan").found.expect("project");
    assert_eq!(
        (found.scope, found.text.as_str()),
        (Scope::Project, "project")
    );
}

#[test]
fn a_lookup_with_no_table_never_finds_a_shipped_workflow() {
    let project = TempDir::new("project");
    let located = Lookup::new(project.path(), None).find("plan");
    assert!(located.found.is_none());
    assert!(matches!(
        Lookup::new(project.path(), None).find_shipped("plan"),
        ShippedName::Unknown
    ));
}

#[test]
fn a_shipped_workflow_has_no_folder_so_it_has_no_prompt_files() {
    let project = TempDir::new("project");
    // A file of the same name in the project folder is not where a shipped workflow reads its prompt files.
    project.write(&format!("{WORKFLOWS}/plan.md"), b"project prompt");
    let table = table();
    let found = Lookup::new(project.path(), None)
        .with_shipped(&table)
        .find("plan")
        .found
        .expect("shipped");
    assert_eq!(found.source.prompt_file_bytes("plan.md"), None);
}

#[test]
fn a_planned_row_is_not_found_by_a_bare_name_and_is_planned_by_its_library_name() {
    let project = TempDir::new("project");
    let table = table();
    let lookup = Lookup::new(project.path(), None).with_shipped(&table);
    assert!(lookup.find("later").found.is_none());
    assert!(matches!(lookup.find_shipped("later"), ShippedName::Planned));
    assert!(matches!(
        lookup.find_shipped("absent"),
        ShippedName::Unknown
    ));
    assert!(matches!(lookup.find_shipped("plan"), ShippedName::Found(_)));
}

#[test]
fn a_library_name_skips_the_project_and_user_files() {
    let project = TempDir::new("project");
    project.write(&format!("{WORKFLOWS}/plan.yml"), b"project");
    let table = table();
    let ShippedName::Found(found) = Lookup::new(project.path(), None)
        .with_shipped(&table)
        .find_shipped("plan")
    else {
        panic!("not found");
    };
    assert_eq!(
        (found.scope, found.text.as_str()),
        (Scope::Shipped, "shipped")
    );
}

#[test]
fn the_reference_of_a_shipped_workflow_carries_the_library_prefix() {
    let project = TempDir::new("project");
    project.write(&format!("{WORKFLOWS}/plan.yml"), b"project");
    let table = table();
    let lookup = Lookup::new(project.path(), None).with_shipped(&table);
    let ShippedName::Found(shipped) = lookup.find_shipped("plan") else {
        panic!("not found");
    };
    assert_eq!(shipped.reference("plan"), "library/plan");
    let project_file = lookup.find("plan").found.expect("project");
    assert_eq!(project_file.reference("plan"), "plan");
}

#[test]
fn a_skipped_file_is_listed_when_the_lookup_reaches_the_shipped_workflow() {
    let project = TempDir::new("project");
    project.write(&format!("{WORKFLOWS}/plan.yml"), &[0xff, 0xfe]);
    let table = table();
    let located = Lookup::new(project.path(), None)
        .with_shipped(&table)
        .find("plan");
    assert_eq!(located.found.expect("shipped").scope, Scope::Shipped);
    assert_eq!(
        located.skipped,
        [Skipped {
            scope: Scope::Project,
            reason: Skip::NotUtf8
        }]
    );
}

#[test]
fn lookup_writes_nothing() {
    let project = TempDir::new("project");
    let home = TempDir::new("home");
    let lookup = Lookup::new(project.path(), Some(home.path()));
    let _ = lookup.find("plan");
    assert!(!project.path().join(".konductor").exists());
    assert!(!home.path().join(".konductor").exists());
}

#[test]
fn nothing_is_found_and_nothing_is_skipped_when_the_home_folder_is_unknown() {
    // HOME unset: there is no user folder to look in, and a missing project file is just a miss.
    let project = TempDir::new("project");
    let located = Lookup::new(project.path(), None).find("plan");
    assert!(located.found.is_none());
    assert!(located.skipped.is_empty());
}

#[test]
fn a_project_file_that_is_passed_over_is_listed_with_its_reason() {
    let project = TempDir::new("project");
    let home = TempDir::new("home");
    project.write(&format!("{WORKFLOWS}/big.yml"), &vec![b'a'; 262_145]);
    project.write(&format!("{WORKFLOWS}/bad.yml"), &[0xff, 0xfe]);
    project.mkdir(&format!("{WORKFLOWS}/dir.yml"));
    for name in ["big", "bad", "dir"] {
        home.write(&format!("{WORKFLOWS}/{name}.yml"), b"user");
    }
    let lookup = Lookup::new(project.path(), Some(home.path()));
    let reasons: Vec<_> = ["big", "bad", "dir"]
        .iter()
        .map(|name| {
            let located = lookup.find(name);
            assert_eq!(
                located.found.expect("falls through to the user file").scope,
                Scope::User
            );
            located.skipped
        })
        .collect();
    assert_eq!(
        reasons[0],
        [Skipped {
            scope: Scope::Project,
            reason: Skip::TooLarge
        }]
    );
    assert_eq!(
        reasons[1],
        [Skipped {
            scope: Scope::Project,
            reason: Skip::NotUtf8
        }]
    );
    assert_eq!(
        reasons[2],
        [Skipped {
            scope: Scope::Project,
            reason: Skip::NotRegular
        }]
    );
}

/// The names and scopes of [`Lookup::list_folders`], in its order.
fn listed(lookup: &Lookup) -> Vec<(String, Scope)> {
    lookup
        .list_folders()
        .into_iter()
        .map(|listed| (listed.name, listed.scope))
        .collect()
}

#[test]
fn the_folder_list_names_each_workflow_once_in_name_order_and_the_project_file_wins() {
    let project = TempDir::new("project");
    let home = TempDir::new("home");
    project.write(&format!("{WORKFLOWS}/zeta.yml"), b"project zeta");
    project.write(&format!("{WORKFLOWS}/plan.yml"), b"project plan");
    home.write(&format!("{WORKFLOWS}/plan.yml"), b"user plan");
    home.write(&format!("{WORKFLOWS}/alpha.yml"), b"user alpha");
    let lookup = Lookup::new(project.path(), Some(home.path()));
    assert_eq!(
        listed(&lookup),
        [
            ("alpha".to_string(), Scope::User),
            ("plan".to_string(), Scope::Project),
            ("zeta".to_string(), Scope::Project),
        ]
    );
    let plan = lookup.list_folders().remove(1);
    assert_eq!(
        plan.source.workflow_path("plan"),
        project.path().join(WORKFLOWS).join("plan.yml")
    );
}

#[test]
fn the_folder_list_leaves_out_built_in_workflows_and_files_that_are_not_workflows() {
    let project = TempDir::new("project");
    let home = TempDir::new("home");
    let table = table();
    project.write(&format!("{WORKFLOWS}/plan.md"), b"a prompt");
    project.write(&format!("{WORKFLOWS}/Bad Name.yml"), b"x");
    project.mkdir(&format!("{WORKFLOWS}/folder.yml"));
    // A folder file the engine may not read gives way to the built-in `plan`, which is still not listed.
    project.write(&format!("{WORKFLOWS}/plan.yml"), &vec![b'a'; 262_145]);
    let lookup = Lookup::new(project.path(), Some(home.path())).with_shipped(&table);
    assert_eq!(
        lookup.find("plan").found.expect("shipped").scope,
        Scope::Shipped
    );
    assert_eq!(listed(&lookup), []);
}

#[test]
fn the_folder_list_uses_the_user_file_when_the_project_file_cannot_be_read() {
    let project = TempDir::new("project");
    let home = TempDir::new("home");
    project.write(&format!("{WORKFLOWS}/plan.yml"), &vec![b'a'; 262_145]);
    home.write(&format!("{WORKFLOWS}/plan.yml"), b"user");
    project.write(&format!("{WORKFLOWS}/big.yml"), &vec![b'a'; 262_145]);
    let lookup = Lookup::new(project.path(), Some(home.path()));
    assert_eq!(listed(&lookup), [("plan".to_string(), Scope::User)]);
}

#[test]
fn the_folder_list_looks_at_no_more_than_the_scan_limit_of_entries_in_a_folder() {
    let project = TempDir::new("project");
    for n in 0..=MAX_ENTRIES {
        project.write(&format!("{WORKFLOWS}/w{n:04}.yml"), b"x");
    }
    let lookup = Lookup::new(project.path(), None);
    assert_eq!(listed(&lookup).len(), MAX_ENTRIES);
}

#[test]
fn a_lookup_without_a_project_finds_and_lists_only_the_user_folder() {
    let home = TempDir::new("home");
    home.write(&format!("{WORKFLOWS}/mine.yml"), b"user");
    let lookup = Lookup::without_project(Some(home.path()));
    assert_eq!(listed(&lookup), [("mine".to_string(), Scope::User)]);
    assert_eq!(lookup.find("mine").found.expect("user").scope, Scope::User);
}

#[test]
fn the_folder_list_has_no_user_folder_without_a_home() {
    let project = TempDir::new("project");
    project.write(&format!("{WORKFLOWS}/plan.yml"), b"project");
    assert_eq!(
        listed(&Lookup::new(project.path(), None)),
        [("plan".to_string(), Scope::Project)]
    );
}

#[cfg(unix)]
mod unix {
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};

    #[test]
    fn a_project_link_is_listed_as_a_link_and_the_user_file_is_used() {
        let project = TempDir::new("project");
        let home = TempDir::new("home");
        project.write("outside.yml", b"x");
        project.mkdir(WORKFLOWS);
        symlink(
            project.path().join("outside.yml"),
            project.path().join(WORKFLOWS).join("plan.yml"),
        )
        .expect("link");
        home.write(&format!("{WORKFLOWS}/plan.yml"), b"user");
        let located = Lookup::new(project.path(), Some(home.path())).find("plan");
        assert_eq!(located.found.expect("found").scope, Scope::User);
        assert_eq!(
            located.skipped,
            [Skipped {
                scope: Scope::Project,
                reason: Skip::Link
            }]
        );
    }

    /// Says so out loud when a permission test cannot run, so a pass is never mistaken for a check.
    fn skip_notice() {
        eprintln!("SKIPPED: mode 000 is still readable here (running as root), so this test checked nothing.");
    }

    /// Whether a mode 000 file is really unreadable here. It is not for root.
    fn unreadable(path: &std::path::Path) -> bool {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o000)).expect("chmod");
        std::fs::File::open(path).is_err()
    }

    #[test]
    fn an_unreadable_project_file_falls_through_to_the_user_file_and_is_listed() {
        // The chosen behavior: a file the rules cannot read is treated as not there, so the user file is used. The
        // caller shows the skipped file, so the choice is visible.
        let project = TempDir::new("project");
        let home = TempDir::new("home");
        let file = project.write(&format!("{WORKFLOWS}/plan.yml"), b"project");
        home.write(&format!("{WORKFLOWS}/plan.yml"), b"user");
        if !unreadable(&file) {
            skip_notice();
            return;
        }
        let located = Lookup::new(project.path(), Some(home.path())).find("plan");
        assert_eq!(located.found.expect("found").text, "user");
        assert_eq!(
            located.skipped,
            [Skipped {
                scope: Scope::Project,
                reason: Skip::Unreadable
            }]
        );
    }

    #[test]
    fn an_unreadable_project_file_with_no_user_file_finds_nothing_and_is_listed() {
        let project = TempDir::new("project");
        let file = project.write(&format!("{WORKFLOWS}/plan.yml"), b"project");
        if !unreadable(&file) {
            skip_notice();
            return;
        }
        let located = Lookup::new(project.path(), None).find("plan");
        assert!(located.found.is_none());
        assert_eq!(
            located.skipped,
            [Skipped {
                scope: Scope::Project,
                reason: Skip::Unreadable
            }]
        );
    }

    fn unreadable_dir(path: &std::path::Path) -> bool {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o000)).expect("chmod");
        std::fs::read_dir(path).is_err()
    }

    /// Gives the folder back its mode so that the temporary directory can be removed.
    fn restore(path: &std::path::Path) {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).expect("chmod");
    }

    #[test]
    fn an_unreadable_project_folder_falls_through_to_the_user_file_and_is_listed() {
        let project = TempDir::new("project");
        let home = TempDir::new("home");
        project.write(&format!("{WORKFLOWS}/plan.yml"), b"project");
        home.write(&format!("{WORKFLOWS}/plan.yml"), b"user");
        let folder = project.path().join(WORKFLOWS);
        if !unreadable_dir(&folder) {
            skip_notice();
            return;
        }
        let located = Lookup::new(project.path(), Some(home.path())).find("plan");
        restore(&folder);
        assert_eq!(located.found.expect("found").text, "user");
        assert_eq!(
            located.skipped,
            [Skipped {
                scope: Scope::Project,
                reason: Skip::Unreadable
            }]
        );
    }

    #[test]
    fn an_unreadable_project_folder_with_no_user_file_finds_nothing_and_is_listed() {
        let project = TempDir::new("project");
        project.write(&format!("{WORKFLOWS}/plan.yml"), b"project");
        let folder = project.path().join(WORKFLOWS);
        if !unreadable_dir(&folder) {
            skip_notice();
            return;
        }
        let located = Lookup::new(project.path(), None).find("plan");
        restore(&folder);
        assert!(located.found.is_none());
        assert_eq!(
            located.skipped,
            [Skipped {
                scope: Scope::Project,
                reason: Skip::Unreadable
            }]
        );
    }
}
