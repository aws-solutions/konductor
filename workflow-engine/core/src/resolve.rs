// SPDX-License-Identifier: Apache-2.0
//! The port through which a check reaches the workflow that a `uses` stage names (spec: "Where a name resolves" and
//! "Which file a name finds"). The adapters crate implements it.

use crate::source::WorkflowSource;

/// Where a workflow lives. A bare name is looked up from the place of the file that holds the stage and farther.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Place {
    Project,
    User,
    /// Built into the binary.
    Shipped,
}

/// The workflow that a `uses` value names, as a resolver found it.
pub struct Resolved {
    pub place: Place,
    pub bytes: Vec<u8>,
    /// Where its prompt files are read.
    pub source: Box<dyn WorkflowSource>,
}

/// What a resolver answers for one `uses` value: the workflow it found, if any, and the nearer places whose file of
/// that name the file rules treat as not there.
pub struct Resolution {
    pub found: Option<Resolved>,
    pub skipped: Vec<Place>,
}

impl Resolution {
    /// The workflow that the stage uses. A shipped one found behind a nearer file that was passed over is not used, so
    /// a broken file never turns into a workflow that the author did not write (spec: "Which file a name finds").
    pub fn target(&self) -> Option<&Resolved> {
        self.found
            .as_ref()
            .filter(|found| found.place != Place::Shipped || self.skipped.is_empty())
    }
}

/// Finds the workflow that a `uses` value names.
pub trait Resolver {
    /// Whether this resolver reads files at all. A check through one that does not treats each target as not read,
    /// never as missing, and is the check of one file alone.
    fn reads_files(&self) -> bool;

    /// The workflow that `uses` names from a file at `from`, nearest first: a bare name from the place of the file and
    /// farther, and `library/<name>` from the shipped place only. A nearer file that is passed over is in `skipped`.
    fn resolve(&self, from: Place, uses: &str) -> Resolution;
}

/// A resolver and the place of the file being checked: what [`crate::check_text`] reaches other files through.
#[derive(Clone, Copy)]
pub struct Reach<'a> {
    pub resolver: &'a dyn Resolver,
    pub place: Place,
}

#[cfg(test)]
mod tests {
    use super::{Place, Reach, Resolution, Resolver};
    use crate::WorkflowSource;

    const TEXT: &str = "format: konductor/1\nversion: 0.1.0\nintent:\n  outcome: Do it.\nstages:\n  - name: check\n    uses: review-code\n";

    /// The reads-nothing resolver. It reads no file, so a check through it is the check of one file alone.
    struct ReadsNothing;

    impl Resolver for ReadsNothing {
        fn reads_files(&self) -> bool {
            false
        }

        fn resolve(&self, _: Place, uses: &str) -> Resolution {
            panic!("a check through a resolver that reads no files asked for {uses}")
        }
    }

    struct NoFiles;

    impl WorkflowSource for NoFiles {
        fn workflow_bytes(&self, _: &str) -> Option<Vec<u8>> {
            None
        }
        fn prompt_file_bytes(&self, _: &str) -> Option<Vec<u8>> {
            None
        }
    }

    /// A resolver that reads files and records what it is asked.
    #[cfg(feature = "preview-slice-7")]
    struct Recording(std::cell::RefCell<Vec<(Place, String)>>);

    #[cfg(feature = "preview-slice-7")]
    impl Resolver for Recording {
        fn reads_files(&self) -> bool {
            true
        }

        fn resolve(&self, from: Place, uses: &str) -> Resolution {
            self.0.borrow_mut().push((from, uses.to_string()));
            Resolution {
                found: None,
                skipped: Vec::new(),
            }
        }
    }

    #[cfg(feature = "preview-slice-7")]
    #[test]
    fn the_check_asks_for_each_valid_uses_value_from_the_place_of_the_file() {
        let text = format!(
            "{TEXT}  - name: bad\n    uses: a/b\n  - name: other\n    uses: library/plan\n"
        );
        let recording = Recording(Default::default());
        let reach = Reach {
            resolver: &recording,
            place: Place::User,
        };
        crate::check_text("t", &text, &NoFiles, Some(reach));
        let asked = recording.0.into_inner();
        let user = |uses: &str| (Place::User, uses.to_string());
        assert_eq!(asked, [user("review-code"), user("library/plan")]);
    }

    #[test]
    fn a_resolver_that_reads_nothing_gives_the_answer_of_no_resolver() {
        let text = TEXT;
        let reach = Reach {
            resolver: &ReadsNothing,
            place: Place::Project,
        };
        let through = crate::check_text("t", text, &NoFiles, Some(reach));
        let alone = crate::check_text("t", text, &NoFiles, None);
        assert_eq!(through.diagnostics, alone.diagnostics);
        assert_eq!(through.workflow, alone.workflow);
        // A target that is not read is not missing.
        if cfg!(feature = "preview-slice-7") {
            assert_eq!(through.diagnostics, vec![]);
        }
    }
}
