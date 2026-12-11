// SPDX-License-Identifier: Apache-2.0
//! Lookup of a bare name: the project file, then the user file, then the workflow that is built into the binary (D5).
//! `library/<name>` names the built-in workflow and skips the two folders.

use std::path::Path;

use workflow_core::rules::decode_file;

use crate::file_source::{FileSource, Skip};
use crate::shipped::Library;

/// Where a workflow was found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scope {
    Project,
    User,
    /// Built into the binary. Its source is empty, so it has no prompt files.
    Shipped,
}

/// A workflow file that lookup found: its text, and the folder it came from, which is where its prompt files are.
#[derive(Debug)]
pub struct Found {
    pub scope: Scope,
    pub text: String,
    pub source: FileSource,
}

impl Found {
    /// The name a user types for this workflow and a trust record is keyed by: `library/<name>` for a shipped one, so
    /// a project file with the same stem keeps its own record, and `name` for the others.
    pub fn reference(&self, name: &str) -> String {
        match self.scope {
            Scope::Shipped => format!("library/{name}"),
            Scope::Project | Scope::User => name.to_string(),
        }
    }
}

/// What `library/<name>` names.
#[derive(Debug)]
pub enum ShippedName {
    Found(Found),
    /// A row of the table that has no text in this build.
    Planned,
    Unknown,
}

/// A nearer file that exists and was passed over, and why.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Skipped {
    pub scope: Scope,
    pub reason: Skip,
}

/// A workflow that [`Lookup::list_folders`] lists: its name, and the folder that a bare name opens it from.
#[derive(Debug, Clone)]
pub struct Listed {
    pub name: String,
    pub scope: Scope,
    pub source: FileSource,
}

/// What lookup found, and what it passed over on the way.
#[derive(Debug)]
pub struct Located {
    pub found: Option<Found>,
    pub skipped: Vec<Skipped>,
}

/// The folders to look in, nearest first.
#[derive(Debug)]
pub struct Lookup {
    project: FileSource,
    user: Option<FileSource>,
    shipped: Library,
}

impl Lookup {
    /// `project_root` is the root of the project and `home` the user's home folder, if there is one.
    pub fn new(project_root: &Path, home: Option<&Path>) -> Lookup {
        Lookup {
            project: FileSource::under(project_root),
            user: home.map(FileSource::under),
            shipped: Library::none(),
        }
    }

    /// The user folder only, for a session with no project: a name is not looked up in the working folder.
    pub fn without_project(home: Option<&Path>) -> Lookup {
        Lookup {
            project: FileSource::empty(),
            user: home.map(FileSource::under),
            shipped: Library::none(),
        }
    }

    /// Adds the built-in workflows as the last place a bare name is looked up, and the place `library/<name>` names.
    pub fn with_shipped(mut self, shipped: &Library) -> Lookup {
        self.shipped = shipped.clone();
        self
    }

    /// The built-in workflow `library/<name>`. A row with no text is planned and is not a workflow of this build.
    pub fn find_shipped(&self, name: &str) -> ShippedName {
        match self.shipped.get(name) {
            None => ShippedName::Unknown,
            Some(entry) => match &entry.text {
                None => ShippedName::Planned,
                Some(text) => ShippedName::Found(Found {
                    scope: Scope::Shipped,
                    text: text.clone(),
                    source: FileSource::empty(),
                }),
            },
        }
    }

    /// The nearest workflow named `name` that the engine may read, and the built-in one after the two folders. A file
    /// that the file rules treat as not there, such as a link or one over the size limit, does not hide a farther one,
    /// and is listed in `skipped` so the caller can say which file was used and why a nearer one was not.
    pub fn find(&self, name: &str) -> Located {
        self.find_in(name, None)
    }

    /// Each workflow of the project and user folders that a bare name opens, in the order of their names. A name in both
    /// folders is listed once, with the file that [`Lookup::find`] picks, and a name whose files the engine may not read
    /// is left out. Built-in workflows are not listed. Each file is read to apply that rule, and its text is dropped.
    pub fn list_folders(&self) -> Vec<Listed> {
        let mut names = self.project.workflow_names();
        if let Some(user) = &self.user {
            names.extend(user.workflow_names());
        }
        names.sort_unstable();
        names.dedup();
        names
            .into_iter()
            .filter_map(|name| {
                let Found { scope, source, .. } = self.find_in(&name, None).found?;
                (scope != Scope::Shipped).then_some(Listed {
                    name,
                    scope,
                    source,
                })
            })
            .collect()
    }

    /// Like [`Lookup::find`], but only in the folder of `scope` when one is given. A run records where its workflow was
    /// found, and `flow verify` asks for that one, so a file of the same name in a nearer folder does not stand in for it.
    pub fn find_in(&self, name: &str, only: Option<Scope>) -> Located {
        let mut skipped = Vec::new();
        let candidates = [
            (Scope::Project, Some(&self.project)),
            (Scope::User, self.user.as_ref()),
        ];
        for (scope, source) in candidates {
            if only.is_some_and(|wanted| wanted != scope) {
                continue;
            }
            let Some(source) = source else { continue };
            let bytes = match source.try_workflow_bytes(name) {
                Ok(Some(bytes)) => bytes,
                Ok(None) => continue,
                Err(reason) => {
                    skipped.push(Skipped { scope, reason });
                    continue;
                }
            };
            match decode_file(bytes) {
                Some(text) => {
                    let found = Found {
                        scope,
                        text,
                        source: source.clone(),
                    };
                    return Located {
                        found: Some(found),
                        skipped,
                    };
                }
                None => skipped.push(Skipped {
                    scope,
                    reason: Skip::NotUtf8,
                }),
            }
        }
        // A planned row is not a workflow of this build, so a bare name that only it has is not found. The built-in
        // ones are looked at only when no folder was asked for, or when the built-in ones were.
        let found = match self.find_shipped(name) {
            ShippedName::Found(found) if only.is_none_or(|wanted| wanted == Scope::Shipped) => {
                Some(found)
            }
            _ => None,
        };
        Located { found, skipped }
    }
}
