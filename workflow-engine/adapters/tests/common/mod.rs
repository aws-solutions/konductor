// SPDX-License-Identifier: Apache-2.0
//! Helpers shared by the tests of the adapters.
#![allow(dead_code)]

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

pub mod leaderless;

/// A folder in the system temporary directory that is removed when the value is dropped.
pub struct TempDir {
    path: PathBuf,
}

static COUNTER: AtomicUsize = AtomicUsize::new(0);

impl TempDir {
    pub fn new(label: &str) -> TempDir {
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |since| since.as_nanos());
        let path = std::env::temp_dir().join(format!(
            "workflow-adapters-{label}-{}-{n}-{nanos}",
            std::process::id()
        ));
        // A folder of that name from an earlier run is not this test's.
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).expect("create temp dir");
        TempDir { path }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Writes a file under the folder, creating the directories above it.
    pub fn write(&self, relative: &str, bytes: &[u8]) -> PathBuf {
        let target = self.path.join(relative);
        fs::create_dir_all(target.parent().expect("parent")).expect("create dirs");
        fs::write(&target, bytes).expect("write file");
        target
    }

    pub fn mkdir(&self, relative: &str) -> PathBuf {
        let target = self.path.join(relative);
        fs::create_dir_all(&target).expect("create dir");
        target
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

pub const WORKFLOWS: &str = ".konductor/workflows";

/// A project with no files, for a run whose stages declare no outputs.
pub struct NoFiles;

impl workflow_core::ports::ProjectFiles for NoFiles {
    fn probe(&mut self, _: &str, _: u64) -> workflow_core::ports::Probe {
        workflow_core::ports::Probe::Absent
    }
}
