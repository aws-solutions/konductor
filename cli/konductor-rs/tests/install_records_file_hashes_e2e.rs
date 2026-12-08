// SPDX-License-Identifier: Apache-2.0
//
// install_records_file_hashes_e2e.rs -- drives the real binary through `synth`
// and `install --from` and reads the install index it wrote: every file that
// install copied has a record in the entry of its target, and each record holds
// the hash of the bytes that are on disk.
//
// Isolation: `HOME` is a scratch directory of its own, so the index is that
// scratch home's and never the real one. `--target` is always explicit, and
// `--from` needs no network.

use std::path::{Path, PathBuf};
use std::process::{Command, Output};

fn bin() -> &'static str {
    env!("CARGO_BIN_EXE_konductor")
}

fn scratch_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "konductor-install-records-e2e-{name}-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn run_konductor(
    cwd: &Path,
    home: &Path,
    sink: &telemetry_test_sink::TelemetrySink,
    args: &[&str],
) -> Output {
    let mut command = Command::new(bin());
    command.args(args).current_dir(cwd).env("HOME", home);
    for var in sink.env_vars() {
        command.env(var.name, &var.value);
    }
    command.output().expect("failed to spawn konductor binary")
}

/// A source tree with one agent and one skill, which `synth` turns into the
/// files that `install` copies.
fn seed_source(repo_root: &Path, agent_prompt: &str) {
    let agents_dir = repo_root.join("agents");
    std::fs::create_dir_all(&agents_dir).unwrap();
    std::fs::write(
        agents_dir.join("k-example.agent-spec.json"),
        format!(
            r#"{{
  "schemaVersion": "1",
  "name": "k-example",
  "config": {{
    "description": "An example agent.",
    "model": "claude-sonnet-5",
    "systemPrompt": "{agent_prompt}"
  }},
  "clientConfig": {{
    "kiroCli": {{}}
  }}
}}
"#
        ),
    )
    .unwrap();
    let skill_dir = repo_root.join("skills").join("example-skill");
    std::fs::create_dir_all(&skill_dir).unwrap();
    std::fs::write(
        skill_dir.join("SKILL.md"),
        b"---\nname: example-skill\ndescription: An example skill.\n---\n\n# example-skill\n\nBody.\n",
    )
    .unwrap();
}

fn succeeded(output: &Output, what: &str) {
    assert!(
        output.status.success(),
        "{what} must succeed: stderr={}",
        String::from_utf8_lossy(&output.stderr)
    );
}

/// The records of the entry for `target` in the index of `home`, as
/// `(strategy, path, sha256)`.
fn records_in_index(home: &Path, target: &Path) -> Vec<(String, String, String)> {
    let text = std::fs::read_to_string(home.join(".konductor/installs")).expect("an index");
    let index: serde_json::Value = serde_json::from_str(&text).unwrap();
    let canonical = std::fs::canonicalize(target).unwrap();
    let entry = index["installs"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["target_dir"] == canonical.to_str().unwrap())
        .unwrap_or_else(|| panic!("no entry for {} in {text}", canonical.display()));
    assert_eq!(entry["status"], "complete", "{text}");
    let mut records: Vec<(String, String, String)> = entry["files"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|record| {
            (
                record["strategy"].as_str().unwrap().to_string(),
                record["path"].as_str().unwrap().to_string(),
                record["sha256"].as_str().unwrap().to_string(),
            )
        })
        .collect();
    records.sort();
    records
}

#[test]
fn install_records_each_slot_file_with_its_disk_hash() {
    let sink = telemetry_test_sink::TelemetrySink::start();
    let home = scratch_dir("home");
    let repo_root = scratch_dir("repo");
    seed_source(&repo_root, "You are a helpful agent.");
    succeeded(
        &run_konductor(
            &repo_root,
            &home,
            &sink,
            &["synth", "--from", &repo_root.display().to_string()],
        ),
        "synth",
    );
    let target = scratch_dir("target");
    let install = |from: &Path| {
        run_konductor(
            &target,
            &home,
            &sink,
            &[
                "install",
                "--from",
                &from.display().to_string(),
                "--target",
                &target.display().to_string(),
                "--harness",
                "kiro-cli-v2",
            ],
        )
    };
    succeeded(&install(&repo_root), "install --from");

    let records = records_in_index(&home, &target);
    assert!(
        !records.is_empty(),
        "install must record the files it wrote"
    );
    for (strategy, path, sha256) in &records {
        assert_eq!(strategy, "kiro-cli-v2");
        let bytes = std::fs::read(target.join(path))
            .unwrap_or_else(|err| panic!("a record names {path}, which cannot be read: {err}"));
        assert_eq!(
            &konductor_telemetry::sha256_hex(&bytes),
            sha256,
            "the record of {path} must hold the hash of the bytes on disk"
        );
    }
    let paths: Vec<&str> = records.iter().map(|(_, path, _)| path.as_str()).collect();
    assert!(paths.contains(&".kiro/agents/k-example.json"), "{paths:?}");
    assert!(
        paths
            .iter()
            .any(|path| path.ends_with("example-skill/SKILL.md")),
        "{paths:?}"
    );

    // Every file the strategy hashed is recorded: the records are the manifest
    // slot's files, with the hashes the strategy computed.
    let manifest: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(target.join(".konductor/manifest")).unwrap())
            .unwrap();
    let mut from_manifest: Vec<(String, String, String)> = manifest["strategies"][0]["files"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|file| file["sha256"].is_string())
        .map(|file| {
            (
                "kiro-cli-v2".to_string(),
                file["path"].as_str().unwrap().to_string(),
                file["sha256"].as_str().unwrap().to_string(),
            )
        })
        .collect();
    from_manifest.sort();
    assert_eq!(records, from_manifest);

    // A second install of changed content replaces the records of the
    // strategy and leaves no record of a hash that is no longer on disk.
    seed_source(&repo_root, "You are a different agent.");
    succeeded(
        &run_konductor(
            &repo_root,
            &home,
            &sink,
            &["synth", "--from", &repo_root.display().to_string()],
        ),
        "synth again",
    );
    succeeded(&install(&repo_root), "install --from again");
    let after = records_in_index(&home, &target);
    assert_eq!(after.len(), records.len());
    assert_ne!(after, records, "the agent file changed, so its hash did");
    for (_, path, sha256) in &after {
        let bytes = std::fs::read(target.join(path)).unwrap();
        assert_eq!(&konductor_telemetry::sha256_hex(&bytes), sha256, "{path}");
    }

    for dir in [&home, &repo_root, &target] {
        std::fs::remove_dir_all(dir).ok();
    }
}

/// The status of the entry for `target` in the index of `home`.
fn status_in_index(home: &Path, target: &Path) -> String {
    let text = std::fs::read_to_string(home.join(".konductor/installs")).expect("an index");
    let index: serde_json::Value = serde_json::from_str(&text).unwrap();
    let canonical = std::fs::canonicalize(target).unwrap();
    index["installs"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["target_dir"] == canonical.to_str().unwrap())
        .unwrap_or_else(|| panic!("no entry for {} in {text}", canonical.display()))["status"]
        .as_str()
        .unwrap()
        .to_string()
}

/// `synth` and one `install --from` with the Kiro CLI harness, in a home and a target of their own.
struct Installed {
    sink: telemetry_test_sink::TelemetrySink,
    home: PathBuf,
    repo_root: PathBuf,
    target: PathBuf,
}

impl Installed {
    fn new(label: &str) -> Installed {
        let sink = telemetry_test_sink::TelemetrySink::start();
        let home = scratch_dir(&format!("{label}-home"));
        let repo_root = scratch_dir(&format!("{label}-repo"));
        let target = scratch_dir(&format!("{label}-target"));
        seed_source(&repo_root, "You are a helpful agent.");
        let synth = run_konductor(
            &repo_root,
            &home,
            &sink,
            &["synth", "--from", &repo_root.display().to_string()],
        );
        succeeded(&synth, "synth");
        let installed = Installed {
            sink,
            home,
            repo_root,
            target,
        };
        succeeded(&installed.run("install"), "install --from");
        installed
    }

    /// `install` or `update` from the source into the target.
    fn run(&self, command: &str) -> Output {
        run_konductor(
            &self.target,
            &self.home,
            &self.sink,
            &[
                command,
                "--from",
                &self.repo_root.display().to_string(),
                "--target",
                &self.target.display().to_string(),
                "--harness",
                "kiro-cli-v2",
            ],
        )
    }
}

impl Drop for Installed {
    fn drop(&mut self) {
        for dir in [&self.home, &self.repo_root, &self.target] {
            // A folder that a test made read-only is made writable first.
            let _ = Command::new("chmod")
                .args(["-R", "u+rwx"])
                .arg(dir)
                .status();
            std::fs::remove_dir_all(dir).ok();
        }
    }
}

#[test]
fn a_failed_update_says_the_entry_was_left_unfinished() {
    use std::os::unix::fs::PermissionsExt;
    let installed = Installed::new("failed-update");
    assert_eq!(
        status_in_index(&installed.home, &installed.target),
        "complete"
    );
    let agents = installed.target.join(".kiro/agents");
    std::fs::set_permissions(&agents, std::fs::Permissions::from_mode(0o555)).unwrap();
    // A user who can write anyway (root) cannot make the update fail: nothing to test then.
    if std::fs::write(agents.join("probe"), b"x").is_ok() {
        return;
    }
    let output = installed.run("update");
    assert!(!output.status.success(), "the update must fail");
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("left unfinished"), "{stderr}");
    assert_eq!(
        status_in_index(&installed.home, &installed.target),
        "in_progress"
    );
}

#[test]
fn a_failed_install_says_the_entry_was_left_unfinished() {
    let installed = Installed::new("failed-install");
    // A file where the strategy needs a folder.
    std::fs::remove_dir_all(installed.target.join(".kiro")).unwrap();
    std::fs::write(installed.target.join(".kiro"), b"not a folder").unwrap();
    let output = installed.run("install");
    assert!(!output.status.success(), "the install must fail");
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("left unfinished"), "{stderr}");
    assert_eq!(
        status_in_index(&installed.home, &installed.target),
        "in_progress"
    );
}

#[test]
fn an_update_warning_goes_to_standard_error_and_not_to_standard_output() {
    let installed = Installed::new("update-warning");
    // The install record is unreadable, so the update replaces it and says so.
    std::fs::write(
        installed.target.join(".konductor/install-info.json"),
        b"not json",
    )
    .unwrap();
    let output = installed.run("update");
    succeeded(&output, "update");
    let (stdout, stderr) = (
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr),
    );
    assert!(
        stderr.contains("konductor update: warning:") && stderr.contains("could not be read"),
        "stderr: {stderr}\nstdout: {stdout}"
    );
    assert!(!stdout.contains("konductor update: warning:"), "{stdout}");
    assert!(!stdout.contains("could not be read"), "{stdout}");
}
