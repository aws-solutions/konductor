// SPDX-License-Identifier: Apache-2.0
//! The workflows of the project and user folders: `listWorkflows` lists them, and `openWorkflow` moves the session root
//! to one. Both find a name with the lookup that `flow view` opens it with, so the page offers and opens the same file.
//! With no project they leave out the working folder, which `flow view` still looks in. Neither writes a file.

use std::fs;
use std::path::Path;

use workflow_core::check_text;
use workflow_core::json::Json;
use workflow_core::rules::is_name;

use crate::lookup::{Lookup, Scope};

use super::api::{document, ok, only_fields, text_of, trust_of, ApiError, Reply};
use super::new_file::refuse_while_running;
use super::{OpenRoot, Root, Shared};

/// `<home>/rest` as `~/rest`, and any other path as it is, for showing to a person.
pub(super) fn display_path(path: &Path, home: Option<&Path>) -> String {
    // The working folder comes back from the system with its links resolved, so a `HOME` that is a link is compared
    // by its real path too.
    let under_home = |home: &Path| {
        path.strip_prefix(home)
            .map(Path::to_path_buf)
            .ok()
            .or_else(|| {
                let real_home = fs::canonicalize(home).ok()?;
                let real_path = fs::canonicalize(path).ok()?;
                real_path
                    .strip_prefix(real_home)
                    .map(Path::to_path_buf)
                    .ok()
            })
    };
    match home.and_then(under_home) {
        Some(rest) if rest.as_os_str().is_empty() => "~".to_string(),
        Some(rest) => format!("~/{}", rest.display()),
        None => path.display().to_string(),
    }
}

/// The folders of this session. With no project, a create answers `no_project`, so the working folder is not a project
/// here either and only the user folder is looked in.
fn lookup(shared: &Shared) -> Lookup {
    let home = shared.config.home.as_deref();
    match shared.config.new_files {
        Ok(_) => Lookup::new(&shared.config.project_root, home),
        Err(_) => Lookup::without_project(home),
    }
}

fn scope_name(scope: Scope) -> &'static str {
    match scope {
        Scope::Project => "project",
        Scope::User => "user",
        Scope::Shipped => "shipped",
    }
}

/// `listWorkflows`.
pub fn list_workflows(shared: &Shared) -> Result<Reply, ApiError> {
    let home = shared.config.home.as_deref();
    let workflows = lookup(shared)
        .list_folders()
        .into_iter()
        .map(|listed| {
            let mut entry = Json::object();
            entry.insert("name", Json::str(&listed.name));
            entry.insert("scope", Json::str(scope_name(listed.scope)));
            let path = listed.source.workflow_path(&listed.name);
            entry.insert("path", Json::Str(display_path(&path, home)));
            entry
        })
        .collect();
    let mut body = Json::object();
    body.insert("workflows", Json::Array(workflows));
    ok(body)
}

/// `openWorkflow`: a bare name, found in the project or user folder, becomes the session root. A built-in name is not
/// found here, because a built-in workflow has no file to save and is opened as a Library copy.
pub fn open_workflow(shared: &Shared, body: &Json) -> Result<Reply, ApiError> {
    open_workflow_with(shared, body, &|| {})
}

/// [`open_workflow`] with a call a test can use once both locks are held.
pub(super) fn open_workflow_with(
    shared: &Shared,
    body: &Json,
    after_locks: &dyn Fn(),
) -> Result<Reply, ApiError> {
    only_fields(body, &["name"])?;
    let name = text_of(body, "name")?.ok_or_else(|| ApiError::new("bad_request"))?;
    if !is_name(&name) {
        return Err(ApiError::new("bad_name"));
    }
    // The same lock order as a create, so no run starts and no save lands between the look and the move.
    let _no_start = shared
        .starts
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let _no_save = shared
        .saves
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    after_locks();
    let found = lookup(shared).find(&name).found.ok_or_else(|| {
        ApiError::new("not_found").message("There is no workflow with this name in your folders.")
    })?;
    refuse_while_running(shared)?;
    let checked = check_text(&name, &found.text, &found.source, None);
    super::api::refuse_uses(&checked)?;
    {
        let mut root = shared
            .root
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *root = Root {
            open: Some(OpenRoot {
                name: name.clone(),
                source: found.source.clone(),
                scope: found.scope,
            }),
            generation: root.generation + 1,
        };
    }
    // The root has moved, so a start and a save no longer have to wait: the trust assessment reads prompt and agent
    // files and needs only `found`, which no other request changes.
    drop(_no_save);
    drop(_no_start);
    let trust = trust_of(shared, &name, &checked, &found);
    ok(document(
        &name,
        found.text.as_bytes(),
        &found.text,
        &checked,
        trust,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn a_path_under_home_is_shown_with_a_tilde_and_any_other_as_it_is() {
        let home = PathBuf::from("/home/someone");
        assert_eq!(
            display_path(&home.join("work/app"), Some(&home)),
            "~/work/app"
        );
        assert_eq!(display_path(&home, Some(&home)), "~");
        assert_eq!(display_path(Path::new("/srv/app"), Some(&home)), "/srv/app");
        assert_eq!(
            display_path(Path::new("/home/someone-else/app"), Some(&home)),
            "/home/someone-else/app"
        );
        assert_eq!(display_path(&home.join("app"), None), "/home/someone/app");
    }

    #[cfg(unix)]
    #[test]
    fn a_home_that_is_a_link_still_shows_the_real_folder_under_it_with_a_tilde() {
        let dir = std::env::temp_dir().join(format!("canvas-local-home-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("real/work")).unwrap();
        std::os::unix::fs::symlink(dir.join("real"), dir.join("link")).unwrap();
        assert_eq!(
            display_path(&dir.join("real/work"), Some(&dir.join("link"))),
            "~/work"
        );
        let _ = fs::remove_dir_all(&dir);
    }
}
