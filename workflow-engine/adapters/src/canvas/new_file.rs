// SPDX-License-Identifier: Apache-2.0
//! Writing a new workflow file and moving the session root to it. `createWorkflow` ends here, and so does a library
//! copy: both write a name that nothing has, in the project's workflow folder, and the session is on that file after.
//!
//! The write is the decision. Looking first only makes a taken name win over a running workspace, as the contract
//! orders them. `write_workflow` links a finished temporary file to the final name, so the kernel refuses a name that
//! appeared a moment ago, even from another process.

use workflow_core::json::Json;
use workflow_core::{check_text, Checked};

use crate::file_source::{FileSource, Skip, WriteError};
use crate::lookup::{Found, Scope};
use crate::run_lock::{FileRunLock, Peek};

use super::api::{
    document, invalid, io_error, only_fields, text_of, too_large_text, trust_of, ApiError, Reply,
    VERIFYING_MESSAGE,
};
use super::{OpenRoot, Root, Shared};

/// `createWorkflow`: the checks of a save on the text, then the shared write.
pub fn create_workflow(shared: &Shared, body: &Json) -> Result<Reply, ApiError> {
    only_fields(body, &["name", "text"])?;
    let name = text_of(body, "name")?.ok_or_else(|| ApiError::new("bad_request"))?;
    let text = text_of(body, "text")?.ok_or_else(|| ApiError::new("bad_request"))?;
    if !workflow_core::rules::is_name(&name) {
        return Err(ApiError::new("bad_name"));
    }
    too_large_text(&text)?;
    // A prompt file is read from the folder where the new file will sit, and not from the folder of the root. With no
    // such folder nothing can be read, so a text that names a prompt file is refused as a save would refuse it.
    let destination = shared
        .config
        .new_files
        .clone()
        .unwrap_or_else(|_| FileSource::empty());
    let checked = check_text(&name, &text, &destination, None);
    if !checked.is_valid() {
        return Err(invalid(&checked));
    }
    super::api::refuse_uses(&checked)?;
    adopt(shared, &name, &text, &checked)
}

/// Writes `text` as the new file `name` and moves the root to it. `checked` is the check of `text` against the folder
/// it is written to.
pub(super) fn adopt(
    shared: &Shared,
    name: &str,
    text: &str,
    checked: &Checked,
) -> Result<Reply, ApiError> {
    adopt_with(shared, name, text, checked, &|| {}, &|| {}, &|| {})
}

/// [`adopt`] with three calls a test can use: `before_locks` runs before the locks are asked for, `after_locks` runs
/// once both are held, and `after_look` runs after the look at the name and before the write, which is where another
/// process can take the name.
pub(super) fn adopt_with(
    shared: &Shared,
    name: &str,
    text: &str,
    checked: &Checked,
    before_locks: &dyn Fn(),
    after_locks: &dyn Fn(),
    after_look: &dyn Fn(),
) -> Result<Reply, ApiError> {
    let new_files = match &shared.config.new_files {
        Ok(source) => source,
        Err(fix) => return Err(ApiError::new("no_project").with("fix", Json::str(fix))),
    };
    before_locks();
    // `starts` first, because a reader of a run can hold it for a while and a create that waits on it then holds
    // nothing that a save needs.
    let _no_start = shared
        .starts
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let _no_save = shared
        .saves
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    after_locks();
    match new_files.try_workflow_bytes(name) {
        Ok(None) => {}
        // Anything at all that has the name is in the way: a link, a folder or a file the rules cannot read is not a
        // missing file to a writer, and `Skip::NotUtf8` cannot happen here because a look reads no text.
        Ok(Some(_)) | Err(Skip::Link | Skip::NotRegular | Skip::TooLarge | Skip::NotUtf8) => {
            return Err(taken())
        }
        // A file that the server cannot read, in a folder that it can list, has the name. A folder that cannot be listed
        // cannot be told from an occupied name, and nothing is written.
        Err(Skip::Unreadable) if new_files.can_list_folder() => return Err(taken()),
        Err(Skip::Unreadable) => return Err(io_error("the workflow folder could not be read")),
    }
    after_look();
    refuse_while_running(shared)?;
    new_files
        .write_workflow(name, text.as_bytes(), true)
        .map_err(write_error)?;
    {
        let mut root = shared
            .root
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *root = Root {
            open: Some(OpenRoot {
                name: name.to_string(),
                source: new_files.clone(),
                // A new file is always a project file, so it needs trust whatever folder the old root came from.
                scope: Scope::Project,
            }),
            generation: root.generation + 1,
        };
    }
    // The file as a Run of the new root reads it.
    let found = Found {
        scope: Scope::Project,
        text: text.to_string(),
        source: new_files.clone(),
    };
    // The root has moved, so a start and a save no longer have to wait: the trust assessment reads prompt and agent
    // files and needs only `found`, which no other request changes.
    drop(_no_save);
    drop(_no_start);
    let trust = trust_of(shared, name, checked, &found);
    Ok(Reply {
        status: 200,
        body: document(name, text.as_bytes(), text, checked, trust),
    })
}

/// The `already_running` refusal while a run, or a `flow verify`, holds the workspace lock. The caller holds `starts`,
/// so no run starts between this look and its move of the root.
pub(super) fn refuse_while_running(shared: &Shared) -> Result<(), ApiError> {
    match FileRunLock::peek(&shared.config.project_root).map_err(io_error)? {
        Peek::Held(record) => {
            let busy = ApiError::new("already_running");
            Err(match record {
                // A verify has no run, so its record has no id to name. It is refused in the words that a start is.
                Some(record) if record.is_verify() => busy.message(VERIFYING_MESSAGE.to_string()),
                Some(record) => busy.with("run_id", Json::Str(record.run_id)),
                None => busy,
            })
        }
        Peek::Free => Ok(()),
    }
}

/// The name is taken. The answer carries no `current_hash`, because the caller asked for a new name and not for the
/// file that has it.
fn taken() -> ApiError {
    ApiError::new("conflict").message("A workflow with this name already exists.")
}

/// A write that finds the name there is a conflict, and any other failure is the server's own storage.
fn write_error(error: WriteError) -> ApiError {
    match error {
        WriteError::Exists => taken(),
        WriteError::Other(why) => io_error(why),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::canvas::api::{save_workflow_with, send_stage_input_with, start_run_with};
    use crate::canvas::{
        CanvasConfig, CanvasServer, RunEntry, StartRefusal, StartRequest, StartedRun,
    };
    use crate::clock::SystemClock;
    use std::path::{Path, PathBuf};
    use std::sync::Arc;

    const HELLO: &str = "format: konductor/1\nname: hello\nversion: 0.1.0\nintent:\n  outcome: Say hello\nstages:\n  - name: write\n    agent: k-developer\n";

    /// The text of workflow `name`, which checks clean.
    fn text_of_workflow(name: &str) -> String {
        HELLO.replace("name: hello", &format!("name: {name}"))
    }

    /// An entry that starts nothing, so a start that gets past its checks answers a storage error.
    struct Never;

    impl RunEntry for Never {
        fn start(&self, _: &StartRequest) -> Result<StartedRun, StartRefusal> {
            Err(StartRefusal::Storage("a test entry starts nothing".into()))
        }
    }

    /// A server whose root `hello` is a file of the project, or of a user folder when `user_root` is set. A new file
    /// always goes to the project.
    struct Session {
        server: CanvasServer,
        project: PathBuf,
        home: PathBuf,
        dir: PathBuf,
    }

    impl Session {
        fn new(label: &str, user_root: bool) -> Session {
            Session::with_library(label, user_root, crate::shipped::Library::none())
        }

        fn with_library(label: &str, user_root: bool, library: crate::shipped::Library) -> Session {
            let dir = std::env::temp_dir()
                .join(format!("canvas-new-file-{label}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            let project = dir.join("project");
            let home = dir.join("home");
            for folder in [&project, &home] {
                std::fs::create_dir_all(folder.join(".konductor/workflows")).unwrap();
            }
            std::fs::create_dir_all(dir.join("page")).unwrap();
            std::fs::write(dir.join("page/index.html"), "<html></html>").unwrap();
            let base = if user_root { &home } else { &project };
            std::fs::write(base.join(".konductor/workflows/hello.yml"), HELLO).unwrap();
            let server = CanvasServer::start(CanvasConfig {
                root: Some(OpenRoot {
                    name: "hello".to_string(),
                    source: FileSource::under(base),
                    scope: if user_root {
                        Scope::User
                    } else {
                        Scope::Project
                    },
                }),
                new_files: Ok(FileSource::under(&project)),
                library: Box::leak(Box::new(library)),
                project_root: project.clone(),
                home: Some(home.clone()),
                harness: "fake".to_string(),
                konductor_version: "0.0.0-test".to_string(),
                page_dir: dir.join("page"),
                port: None,
                launch_code: "code".to_string(),
                entry: Arc::new(Never),
                clock: Arc::new(SystemClock),
                wait_tick: crate::canvas::WAIT_TICK,
                owner_check: crate::canvas::OWNER_CHECK,
                max_waits_per_run: crate::canvas::MAX_WAITS_PER_RUN,
                max_waits_in_all: crate::canvas::MAX_WAITS_IN_ALL,
            })
            .unwrap();
            Session {
                server,
                project,
                home,
                dir,
            }
        }

        fn shared(&self) -> Arc<Shared> {
            Arc::clone(&self.server.shared)
        }

        fn file(&self, name: &str) -> PathBuf {
            self.project
                .join(format!(".konductor/workflows/{name}.yml"))
        }
    }

    impl Drop for Session {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn create_body(name: &str, text: &str) -> Json {
        let mut body = Json::object();
        body.insert("name", Json::str(name));
        body.insert("text", Json::str(text));
        body
    }

    fn checked(name: &str, text: &str, source: &FileSource) -> Checked {
        check_text(name, text, source, None)
    }

    fn only_in(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .map(|entries| {
                entries
                    .filter_map(|e| e.ok())
                    .map(|e| e.file_name().to_string_lossy().into_owned())
                    .collect()
            })
            .unwrap_or_default();
        names.sort();
        names
    }

    #[test]
    fn a_write_that_finds_the_name_is_a_conflict_and_other_failures_are_io_errors() {
        let exists = write_error(WriteError::Exists);
        assert_eq!((exists.status, exists.code), (409, "conflict"));
        assert!(exists.extra.is_empty(), "no current_hash");
        let other = write_error(WriteError::Other("disk full".into()));
        assert_eq!((other.status, other.code), (500, "io_error"));
        assert!(
            !other.message.contains("disk full"),
            "the cause stays on standard error"
        );
    }

    #[test]
    fn adopt_with_a_name_taken_after_the_look_is_a_conflict_and_touches_nothing() {
        let session = Session::new("taken-after-look", false);
        let shared = session.shared();
        let outside = session.dir.join("outside.yml");
        std::fs::write(&outside, "outside").unwrap();
        let text = text_of_workflow("fresh");
        let source = shared.config.new_files.clone().unwrap();
        let ok = checked("fresh", &text, &source);

        // A file that appears between the look and the write is not replaced.
        let taken_file = session.file("fresh");
        let reply = adopt_with(&shared, "fresh", &text, &ok, &|| {}, &|| {}, &|| {
            std::fs::write(&taken_file, "theirs").unwrap();
        });
        let error = reply.err().expect("refused");
        assert_eq!((error.status, error.code), (409, "conflict"));
        assert_eq!(std::fs::read_to_string(&taken_file).unwrap(), "theirs");
        assert_eq!(shared.root().name(), Some("hello"), "the root did not move");

        // A link that appears there is not followed, and its target is not written.
        #[cfg(unix)]
        {
            let text = text_of_workflow("linked");
            let ok = checked("linked", &text, &source);
            let link = session.file("linked");
            let target = outside.clone();
            let reply = adopt_with(&shared, "linked", &text, &ok, &|| {}, &|| {}, &|| {
                std::os::unix::fs::symlink(&target, &link).unwrap();
            });
            assert_eq!(reply.err().expect("refused").code, "conflict");
            assert_eq!(std::fs::read_to_string(&outside).unwrap(), "outside");
            assert_eq!(shared.root().name(), Some("hello"));
        }
    }

    #[test]
    fn an_open_holds_starts_and_saves_and_moves_the_generation() {
        let session = Session::new("open-locks", false);
        let shared = session.shared();
        std::fs::write(session.file("other"), text_of_workflow("other")).unwrap();
        let before = shared.root().generation;
        let mut body = Json::object();
        body.insert("name", Json::str("other"));
        let seen = std::cell::Cell::new(false);
        let reply = super::super::local::open_workflow_with(&shared, &body, &|| {
            assert!(shared.starts.try_lock().is_err(), "starts is held");
            assert!(shared.saves.try_lock().is_err(), "saves is held");
            seen.set(true);
        });
        assert!(reply.is_ok());
        assert!(seen.get(), "the seam was called");
        assert_eq!(shared.root().generation, before + 1);
    }

    #[test]
    fn a_create_holds_starts_and_saves_when_it_works() {
        let session = Session::new("locks", false);
        let shared = session.shared();
        let text = text_of_workflow("fresh");
        let ok = checked("fresh", &text, shared.config.new_files.as_ref().unwrap());
        let seen = std::cell::Cell::new(false);
        let reply = adopt_with(
            &shared,
            "fresh",
            &text,
            &ok,
            &|| {},
            &|| {
                // Both locks are held by this call, so neither can be taken by anyone else.
                assert!(shared.starts.try_lock().is_err(), "starts is held");
                assert!(shared.saves.try_lock().is_err(), "saves is held");
                seen.set(true);
            },
            &|| {},
        );
        assert!(reply.is_ok());
        assert!(seen.get(), "the seam was called");
        assert!(shared.starts.try_lock().is_ok(), "starts is given back");
        assert!(shared.saves.try_lock().is_ok(), "saves is given back");
    }

    /// A running run this server did not start, written to the project's run store.
    fn running_elsewhere(
        session: &Session,
    ) -> (crate::run_store::FileRunStore, workflow_core::run::Run) {
        use workflow_core::ports::RunStore;
        use workflow_core::run::{Run, RunStatus, StageState, StageStatus};
        let mut store = crate::run_store::FileRunStore::open(&session.project).unwrap();
        let run_id = store.reserve("20261024-0412").unwrap();
        let run = Run {
            run_id,
            workflow: "hello".to_string(),
            harness: "fake".to_string(),
            goal: "Say hello".to_string(),
            status: RunStatus::Running,
            started_at: 1_700_000_000_000,
            finished_at: None,
            exit_code: None,
            stages: vec![StageState {
                name: "write".to_string(),
                status: StageStatus::Running,
                reported_outputs: Vec::new(),
                detail: None,
                iteration: 1,
                passes: Vec::new(),
                wait_ends_at: None,
            }],
            checks: std::collections::BTreeMap::new(),
            owner: crate::process::current_owner(),
            session_group: None,
            scope: None,
            workflow_hash: None,
            output_hashes: Default::default(),
            resumed_from: None,
        };
        store.write_state(&run.run_id, &run.to_text()).unwrap();
        (store, run)
    }

    /// A send does not take `starts`, so it answers while a start holds it. A run that ended between the send's read
    /// and its hand-off to the stage is `not_running`, and one that still runs, which this server did not start, is
    /// `not_this_server`.
    #[test]
    fn a_send_answers_while_a_start_holds_the_start_lock_and_reads_the_run_again() {
        use std::time::Duration;
        use workflow_core::ports::RunStore;
        use workflow_core::run::RunStatus;
        for (label, ends, code) in [
            ("input-ends", true, "not_running"),
            ("input-runs", false, "not_this_server"),
        ] {
            let session = Session::new(label, false);
            let shared = session.shared();
            let (mut store, mut run) = running_elsewhere(&session);
            let mut body = Json::object();
            body.insert("text", Json::str("hello"));
            let (about_to_send, told) = std::sync::mpsc::channel();
            let (go, gone) = std::sync::mpsc::channel::<()>();
            let (answer, answered) = std::sync::mpsc::channel();
            let reply = std::thread::scope(|scope| {
                let _held = shared.starts.lock().unwrap();
                let (shared, run_id, body) = (&shared, &run.run_id, &body);
                scope.spawn(move || {
                    let reply = send_stage_input_with(shared, run_id, "write", body, &|| {
                        about_to_send.send(()).unwrap();
                        let _ = gone.recv();
                    });
                    answer.send(reply).unwrap();
                });
                told.recv_timeout(Duration::from_secs(10))
                    .expect("the send read the run");
                if ends {
                    run.status = RunStatus::Passed;
                    run.finished_at = Some(1_700_000_050_000);
                    run.exit_code = Some(0);
                    store.write_state(&run.run_id, &run.to_text()).unwrap();
                }
                go.send(()).unwrap();
                answered
                    .recv_timeout(Duration::from_secs(10))
                    .expect("the send answered while `starts` was held")
            });
            match reply {
                Err(error) => assert_eq!(error.code, code, "{label}"),
                Ok(_) => panic!("{label}: the send was taken"),
            }
        }
    }

    /// A create that begins while a start holds `starts` does not get past its locks until the start lets go. The start
    /// is this test's own guard. It is released only after the create has said it is about to ask for the locks, and the
    /// create records whether the release had happened when it held them. A create that did not wait for `starts` can
    /// get there first, and the record then says so. Nothing sleeps, and a create that waits always records true.
    #[test]
    fn a_create_waits_for_a_start_that_is_under_way() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let session = Session::new("waits", false);
        let shared = session.shared();
        let text = text_of_workflow("fresh");
        let ok = checked("fresh", &text, shared.config.new_files.as_ref().unwrap());
        let released = AtomicBool::new(false);
        let (about_to_lock, told) = std::sync::mpsc::channel();
        let held = shared.starts.lock().unwrap();
        let held_when_locked = std::thread::scope(|scope| {
            let create = scope.spawn(|| {
                let seen = std::cell::Cell::new(None);
                let reply = adopt_with(
                    &shared,
                    "fresh",
                    &text,
                    &ok,
                    &|| about_to_lock.send(()).unwrap(),
                    &|| seen.set(Some(released.load(Ordering::SeqCst))),
                    &|| {},
                );
                assert!(reply.is_ok());
                seen.get()
            });
            told.recv().unwrap();
            released.store(true, Ordering::SeqCst);
            drop(held);
            create.join().unwrap()
        });
        assert_eq!(
            held_when_locked,
            Some(true),
            "the create held its locks before the start let go"
        );
    }

    /// A save and a start that read the root, wait for their lock, and find that a create moved the root meanwhile are
    /// refused. A root that moved to another name is caught by the name, and a user root that moved to the project
    /// file of the same name only by the generation.
    #[test]
    fn a_save_and_a_start_that_began_before_a_move_are_refused_after_it() {
        for (label, user_root, target) in [
            ("moved-name", false, "other"),
            ("moved-same-name", true, "hello"),
        ] {
            let edited = format!("{HELLO}# edited\n");
            let hash = workflow_core::trust::sha256_hex(HELLO.as_bytes());
            let mut save = Json::object();
            save.insert("text", Json::str(&edited));
            save.insert("base_hash", Json::Str(hash));
            let session = Session::new(&format!("{label}-save"), user_root);
            let shared = session.shared();
            let move_the_root = || {
                create_workflow(&shared, &create_body(target, &text_of_workflow(target)))
                    .expect("the create works");
            };
            let refused = save_workflow_with(&shared, &save, &move_the_root)
                .err()
                .expect("the save is refused");
            assert_eq!(
                (refused.status, refused.code),
                (403, "read_only_workflow"),
                "{label}"
            );
            for file in [
                session.file("hello"),
                session.home.join(".konductor/workflows/hello.yml"),
            ] {
                let text = std::fs::read_to_string(file).unwrap_or_default();
                assert!(
                    !text.contains("# edited"),
                    "{label}: the save wrote nothing"
                );
            }

            let session = Session::new(&format!("{label}-start"), user_root);
            let shared = session.shared();
            let mut params = Json::object();
            params.insert("goal", Json::str("x"));
            let mut run = Json::object();
            run.insert("params", params);
            let move_the_root = || {
                create_workflow(&shared, &create_body(target, &text_of_workflow(target)))
                    .expect("the create works");
            };
            let refused = start_run_with(&shared, &run, &move_the_root)
                .err()
                .expect("the start is refused");
            assert_eq!(
                (refused.status, refused.code),
                (403, "read_only_workflow"),
                "{label}"
            );
        }
    }

    /// A Library run does not read the root, so a create that moves the root while the start waits does not refuse it.
    #[test]
    fn a_library_run_is_not_refused_by_a_move_of_the_root() {
        let library = crate::shipped::Library::from_rows(vec![crate::shipped::Row {
            stem: "ready".to_string(),
            title: "Ready".to_string(),
            summary: "Ready.".to_string(),
            waits: None,
            text: Some(HELLO.replace("name: hello\n", "")),
        }])
        .unwrap();
        let session = Session::with_library("library-run-move", false, library);
        let shared = session.shared();
        let mut params = Json::object();
        params.insert("goal", Json::str("x"));
        let mut run = Json::object();
        run.insert("name", Json::str("library/ready"));
        run.insert("params", params);
        let move_the_root = || {
            create_workflow(&shared, &create_body("moved", &text_of_workflow("moved")))
                .expect("the create works");
        };
        let refused = start_run_with(&shared, &run, &move_the_root)
            .err()
            .expect("the test entry starts nothing");
        // The entry was reached: its storage refusal, not `read_only_workflow`.
        assert_eq!((refused.status, refused.code), (500, "io_error"));
    }

    /// An open that waits for `saves` already holds `starts`, the order a create takes them in, so the two cannot wait
    /// on each other.
    #[test]
    fn an_open_takes_starts_before_it_waits_for_saves() {
        let session = Session::new("open-order", false);
        std::fs::write(session.file("other"), text_of_workflow("other")).unwrap();
        let shared = session.shared();
        let held = shared.saves.lock().unwrap();
        let opener = {
            let shared = Arc::clone(&shared);
            std::thread::spawn(move || {
                super::super::local::open_workflow(&shared, &open_body("other")).is_ok()
            })
        };
        let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
        let mut starts_taken = false;
        while std::time::Instant::now() < until {
            if shared.starts.try_lock().is_err() {
                starts_taken = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        drop(held);
        assert!(opener.join().unwrap(), "the open works once saves is free");
        assert!(
            starts_taken,
            "the open held starts while it waited for saves"
        );
    }

    fn open_body(name: &str) -> Json {
        let mut body = Json::object();
        body.insert("name", Json::str(name));
        body
    }

    /// A save that read the root and then waits for its lock is refused when an open moves the root in that gap, as it
    /// is after a create.
    #[test]
    fn a_save_that_began_before_an_open_is_refused_after_it() {
        let hash = workflow_core::trust::sha256_hex(HELLO.as_bytes());
        let mut save = Json::object();
        save.insert("text", Json::str(&format!("{HELLO}# edited\n")));
        save.insert("base_hash", Json::Str(hash));
        let session = Session::new("open-gap-save", false);
        std::fs::write(session.file("other"), text_of_workflow("other")).unwrap();
        let shared = session.shared();
        let open_the_other = || {
            super::super::local::open_workflow(&shared, &open_body("other"))
                .expect("the open works");
        };
        let refused = save_workflow_with(&shared, &save, &open_the_other)
            .err()
            .expect("the save is refused");
        assert_eq!((refused.status, refused.code), (403, "read_only_workflow"));
        for name in ["hello", "other"] {
            let text = std::fs::read_to_string(session.file(name)).unwrap();
            assert!(!text.contains("# edited"), "{name}: the save wrote nothing");
        }
    }

    /// A save of a user root is refused when an open in its gap moves the root to the project file of the same name,
    /// which only the generation tells apart.
    #[test]
    fn a_save_of_a_user_root_is_refused_after_an_open_of_the_project_file_of_its_name() {
        let hash = workflow_core::trust::sha256_hex(HELLO.as_bytes());
        let mut save = Json::object();
        save.insert("text", Json::str(&format!("{HELLO}# edited\n")));
        save.insert("base_hash", Json::Str(hash));
        let session = Session::new("open-gap-same-name", true);
        std::fs::write(session.file("hello"), HELLO).unwrap();
        let shared = session.shared();
        let open_the_project_file = || {
            super::super::local::open_workflow(&shared, &open_body("hello"))
                .expect("the open works");
        };
        let refused = save_workflow_with(&shared, &save, &open_the_project_file)
            .err()
            .expect("the save is refused");
        assert_eq!((refused.status, refused.code), (403, "read_only_workflow"));
        for file in [
            session.file("hello"),
            session.home.join(".konductor/workflows/hello.yml"),
        ] {
            let text = std::fs::read_to_string(file).unwrap();
            assert!(!text.contains("# edited"), "the save wrote nothing");
        }
    }

    /// A start that read the root and then waits for its lock is refused when an open moves the root in that gap.
    #[test]
    fn a_start_that_began_before_an_open_is_refused_after_it() {
        let session = Session::new("open-gap-start", false);
        std::fs::write(session.file("other"), text_of_workflow("other")).unwrap();
        let shared = session.shared();
        let mut params = Json::object();
        params.insert("goal", Json::str("x"));
        let mut run = Json::object();
        run.insert("params", params);
        let open_the_other = || {
            super::super::local::open_workflow(&shared, &open_body("other"))
                .expect("the open works");
        };
        let refused = start_run_with(&shared, &run, &open_the_other)
            .err()
            .expect("the start is refused");
        assert_eq!((refused.status, refused.code), (403, "read_only_workflow"));
    }

    #[test]
    fn a_create_moves_the_whole_root_and_counts_the_move() {
        let session = Session::new("moves", true);
        let shared = session.shared();
        let before = shared.root();
        let open = before.open.as_ref().expect("a workflow is open");
        assert_eq!(
            (open.name.as_str(), open.scope, before.generation),
            ("hello", Scope::User, 0)
        );
        create_workflow(&shared, &create_body("hello", &text_of_workflow("hello")))
            .expect("created");
        let after = shared.root();
        let open = after.open.as_ref().expect("a workflow is open");
        // Same name as before, and the root is another file: the project's, which needs trust.
        assert_eq!(
            (open.name.as_str(), open.scope, after.generation),
            ("hello", Scope::Project, 1)
        );
        create_workflow(&shared, &create_body("next", &text_of_workflow("next"))).expect("created");
        assert_eq!(shared.root().generation, 2);
    }

    #[test]
    fn a_failed_create_leaves_the_root_and_the_folder() {
        let session = Session::new("refused", false);
        let shared = session.shared();
        let before = only_in(&session.project.join(".konductor/workflows"));
        let generation = shared.root().generation;
        for body in [
            create_body("hello", &text_of_workflow("hello")),
            create_body("bad", "format: ["),
            create_body("other", &text_of_workflow("different")),
        ] {
            assert!(create_workflow(&shared, &body).is_err());
        }
        assert_eq!(
            only_in(&session.project.join(".konductor/workflows")),
            before
        );
        assert_eq!(shared.root().name(), Some("hello"));
        assert_eq!(shared.root().generation, generation);
    }
}
