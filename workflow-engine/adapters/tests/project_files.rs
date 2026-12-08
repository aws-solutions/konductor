// SPDX-License-Identifier: Apache-2.0
//! The probe of a project file: what counts as there, and what is never opened.

mod common;

use std::fs;
use std::process::Command;
use std::time::{Duration, UNIX_EPOCH};

use common::TempDir;
use workflow_adapters::ProjectDir;
use workflow_core::ports::{Probe, ProjectFiles};
use workflow_core::trust::sha256_hex;

fn project() -> (TempDir, ProjectDir) {
    let dir = TempDir::new("project-files");
    let files = ProjectDir::new(dir.path());
    (dir, files)
}

#[test]
fn a_file_that_is_not_there_is_absent() {
    let (dir, mut files) = project();
    assert_eq!(files.probe("DESIGN.md", 100), Probe::Absent);
    fs::create_dir(dir.path().join("docs")).unwrap();
    assert_eq!(files.probe("docs/a.md", 100), Probe::Absent);
    // A folder that is not there makes the file absent too.
    assert_eq!(files.probe("nowhere/deep/a.md", 100), Probe::Absent);
}

#[test]
fn a_regular_file_gives_its_size_its_time_and_a_hash_only_when_asked() {
    let (dir, mut files) = project();
    fs::create_dir(dir.path().join("docs")).unwrap();
    let path = dir.path().join("docs/a.md");
    fs::write(&path, "hello").unwrap();
    let set = UNIX_EPOCH + Duration::from_secs(1_700_000_000);
    fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(set)
        .unwrap();
    let hash = Some(sha256_hex(b"hello"));
    assert_eq!(
        files.probe("docs/a.md", 5),
        Probe::File {
            size: 5,
            modified_ns: Some(1_700_000_000_000_000_000),
            hash: hash.clone()
        }
    );
    // 0 asks for no hash, and a limit under the size gives none.
    for limit in [0, 4] {
        let Probe::File { size, hash, .. } = files.probe("docs/a.md", limit) else {
            panic!("a file");
        };
        assert_eq!((size, hash), (5, None), "limit {limit}");
    }
}

#[test]
fn a_link_to_a_file_is_not_a_file_of_the_project() {
    let (dir, mut files) = project();
    fs::write(dir.path().join("real.md"), "x").unwrap();
    std::os::unix::fs::symlink("real.md", dir.path().join("DESIGN.md")).unwrap();
    assert_eq!(
        files.probe("DESIGN.md", 100),
        Probe::Unusable("a link at DESIGN.md".to_string())
    );
}

#[test]
fn a_link_in_a_folder_of_the_path_is_not_followed() {
    let (dir, mut files) = project();
    let outside = TempDir::new("project-files-outside");
    fs::write(outside.path().join("passwd"), "root").unwrap();
    std::os::unix::fs::symlink(outside.path(), dir.path().join("docs")).unwrap();
    assert_eq!(
        files.probe("docs/passwd", 100),
        Probe::Unusable("a link at docs".to_string())
    );
    // The same one level down.
    fs::create_dir(dir.path().join("a")).unwrap();
    std::os::unix::fs::symlink(outside.path(), dir.path().join("a/b")).unwrap();
    assert_eq!(
        files.probe("a/b/passwd", 100),
        Probe::Unusable("a link at a/b".to_string())
    );
}

#[test]
fn a_folder_where_a_file_should_be_and_a_file_where_a_folder_should_be_are_unusable() {
    let (dir, mut files) = project();
    fs::create_dir(dir.path().join("DESIGN.md")).unwrap();
    assert_eq!(
        files.probe("DESIGN.md", 100),
        Probe::Unusable("is not a regular file".to_string())
    );
    fs::write(dir.path().join("docs"), "a file").unwrap();
    assert_eq!(
        files.probe("docs/a.md", 100),
        Probe::Unusable("docs is not a folder".to_string())
    );
}

#[test]
fn a_pipe_is_not_opened() {
    let (dir, mut files) = project();
    let fifo = dir.path().join("PIPE");
    assert!(Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .unwrap()
        .success());
    // Opening a pipe with no writer would wait for ever, so a return at all shows that it was not opened.
    assert_eq!(
        files.probe("PIPE", 100),
        Probe::Unusable("is not a regular file".to_string())
    );
}

#[test]
fn a_file_over_the_hash_limit_has_its_size_and_time_and_no_hash() {
    let (dir, mut files) = project();
    fs::write(dir.path().join("big.bin"), vec![7u8; 1000]).unwrap();
    let Probe::File {
        size,
        modified_ns,
        hash,
    } = files.probe("big.bin", 999)
    else {
        panic!("a file");
    };
    assert_eq!((size, hash), (1000, None));
    assert!(modified_ns.is_some());
    let Probe::File { hash, .. } = files.probe("big.bin", 1000) else {
        panic!("a file");
    };
    assert_eq!(hash, Some(sha256_hex(&[7u8; 1000])));
}

#[test]
fn a_path_that_leaves_the_project_is_unusable() {
    let (_dir, mut files) = project();
    for path in ["../outside.txt", "/etc/passwd", "a/../b", "", "a//b"] {
        assert!(
            matches!(files.probe(path, 100), Probe::Unusable(_)),
            "{path:?}"
        );
    }
}
