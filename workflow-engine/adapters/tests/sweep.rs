// SPDX-License-Identifier: Apache-2.0
//! The sweep of a session whose group has no leader, with real processes. Linux only: the member step reads `/proc`.
//! Every process sits in a guard that ends it when the test ends or fails, and no test waits for time to pass: a process
//! says it is ready by writing to a fifo, and the test reads it. The sweep waits its own grace, 200 ms, for a member that
//! ignores `TERM`.
#![cfg(target_os = "linux")]

mod common;

use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::os::unix::process::CommandExt;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use common::leaderless::{
    kill, open_fifo_writer, read_fifo, running, Decoy, Identity, Leaderless, READY_DEADLINE,
};
use common::TempDir;
use workflow_adapters::members::{
    end_members_with, new_marker, Environ, Hold, ProcTable, ProcessTable, Signal, Waits,
};
use workflow_adapters::SystemLauncher;
use workflow_core::ports::{
    is_marker, Launch, LaunchEnd, MemberEnd, ProcessGroup, ProcessLauncher, MARKER_VAR,
};
use workflow_core::runner::{sweep_abandoned, SweepResult, SweptGroup};

/// Launches `sh -c 'echo $KONDUCTOR_SESSION_MARKER'` and gives what it printed and the group that was recorded.
fn launch_echo_marker() -> (String, ProcessGroup) {
    let mut recorded = None;
    let launched = SystemLauncher::with_grace_ms(200).launch(
        &Launch {
            program: "sh",
            args: &["-c".to_string(), format!("echo ${MARKER_VAR}")],
            cwd: "/",
            time_limit_ms: 30_000,
            keep_output_bytes: 1000,
            keep_head_bytes: 0,
        },
        &mut |group| {
            recorded = Some(group.clone());
            Ok(())
        },
    );
    assert_eq!(launched.end, LaunchEnd::Exited(0), "{launched:?}");
    (
        launched.output.trim().to_string(),
        recorded.expect("a recorded group"),
    )
}

#[test]
fn a_session_carries_the_marker_that_was_recorded() {
    let (printed, group) = launch_echo_marker();
    assert!(is_marker(&printed), "{printed:?}");
    assert_eq!(group.marker.as_deref(), Some(printed.as_str()));
}

#[test]
fn markers_are_32_hex_and_differ_between_launches() {
    let (first, _) = launch_echo_marker();
    let (second, _) = launch_echo_marker();
    for marker in [&first, &second] {
        assert_eq!(marker.len(), 32, "{marker}");
        assert!(is_marker(marker), "{marker}");
    }
    assert_ne!(first, second);
}

/// The ended members' pids, or a panic that says what the member step did.
fn ended_pids(members: &Option<MemberEnd>) -> Vec<u32> {
    match members {
        Some(MemberEnd::Ended { ended, .. }) => ended.iter().map(|member| member.pid).collect(),
        other => panic!("the member step did not end processes: {other:?}"),
    }
}

#[test]
fn the_sweep_ends_a_member_that_ignores_term_when_the_leader_is_gone() {
    let session = Leaderless::start("leaderless");
    assert!(session.member_runs());
    let began = Instant::now();
    let swept = sweep_abandoned(&session.group, &mut SystemLauncher::with_grace_ms(800));
    assert_eq!(ended_pids(&swept.members), [session.member]);
    assert!(!session.member_runs());
    // The member ignores `TERM`, so it lived until the grace period of the launcher was over and the kill came.
    assert!(
        began.elapsed() >= Duration::from_millis(800),
        "{:?}",
        began.elapsed()
    );
}

#[test]
fn a_member_that_honours_term_is_ended_by_term_and_not_by_kill() {
    let marker = new_marker().unwrap();
    let mut member = Decoy::sleeping(&[(MARKER_VAR, &marker)]);
    // A long grace period: if the sweep waited for it, the member would not have been ended by `TERM`.
    let mut launcher = SystemLauncher::with_grace_ms(30_000).with_end_leftovers(true);
    let began = Instant::now();
    let ended = launcher.end_members(&marker, 0);
    assert!(
        began.elapsed() < Duration::from_secs(20),
        "{:?}",
        began.elapsed()
    );
    let MemberEnd::Ended { ended, .. } = ended else {
        panic!("{ended:?}")
    };
    assert_eq!(
        ended.iter().map(|one| one.pid).collect::<Vec<_>>(),
        [member.pid()]
    );
    // 15 is `TERM`. A member that was killed would show 9.
    assert_eq!(member.exit_signal(Duration::from_secs(10)), Some(15));
}

#[test]
fn the_sweep_leaves_other_processes_alone() {
    let marker = new_marker().unwrap();
    let other = new_marker().unwrap();
    let session = Leaderless::start_with("leaves-others", &marker);
    let decoys = [
        Decoy::sleeping(&[]),
        Decoy::sleeping(&[(MARKER_VAR, &other)]),
        Decoy::sleeping(&[(&format!("X{MARKER_VAR}"), &marker)]),
        Decoy::sleeping(&[(MARKER_VAR, &format!("{marker}x"))]),
        Decoy::with_a_new_environment(&[(MARKER_VAR, &marker)]),
    ];
    let swept = sweep_abandoned(&session.group, &mut SystemLauncher::with_grace_ms(200));
    assert_eq!(ended_pids(&swept.members), [session.member]);
    for (n, decoy) in decoys.iter().enumerate() {
        assert!(running(decoy.pid()), "decoy {n} was ended");
    }
}

/// A recorded group whose leader matches it and is gone once the group is ended, and a process that carries the marker
/// in a group of its own: a daemon that the session started and that left the group.
fn a_group_and_a_member_that_left_it(label: &str) -> (ProcessGroup, Leaderless, Decoy) {
    let marker = new_marker().unwrap();
    let leader = Decoy::sleeping_and_reaped(&[(MARKER_VAR, &marker)]);
    let mut group = SystemLauncher::identify(leader.pid()).expect("the leader's identity");
    group.marker = Some(marker.clone());
    let away = Leaderless::start_with(label, &marker);
    (group, away, leader)
}

#[test]
fn a_member_that_left_the_group_is_listed_and_left_running_without_the_flag() {
    let (group, away, _leader) = a_group_and_a_member_that_left_it("left-the-group");
    let swept = sweep_abandoned(&group, &mut SystemLauncher::with_grace_ms(200));
    assert_eq!(swept.group, SweepResult::Ended);
    let Some(MemberEnd::Ended { ended, left, .. }) = &swept.members else {
        panic!("{:?}", swept.members)
    };
    assert!(ended.is_empty(), "{ended:?}");
    assert_eq!(
        left.iter().map(|one| one.pid).collect::<Vec<_>>(),
        [away.member]
    );
    // The system reported when it started, so the person can tell it from a process of their own.
    assert!(left[0].started_ms.is_some());
    assert!(away.member_runs(), "the member was ended");
    // The lines name it and say how to end it.
    let lines = workflow_adapters::members::swept_lines(
        &SweptGroup {
            run_id: "r1".to_string(),
            group: group.clone(),
            result: swept.group.clone(),
            members: swept.members.clone(),
        },
        workflow_adapters::members::Audience::Terminal,
        false,
    );
    let text = lines.join("\n");
    assert!(
        text.contains(&format!("  {} ", away.member)) && text.contains("(started "),
        "{text}"
    );
    assert!(text.contains("--end-leftovers"), "{text}");
    assert!(text.contains(&format!("kill {}", away.member)), "{text}");
}

#[test]
fn a_member_that_left_the_group_is_ended_after_the_group_with_the_flag() {
    let (group, away, _leader) = a_group_and_a_member_that_left_it("left-the-group-ended");
    let mut launcher = SystemLauncher::with_grace_ms(200).with_end_leftovers(true);
    let swept = sweep_abandoned(&group, &mut launcher);
    assert_eq!(swept.group, SweepResult::Ended);
    assert_eq!(ended_pids(&swept.members), [away.member]);
    let Some(MemberEnd::Ended { left, .. }) = &swept.members else {
        panic!("{:?}", swept.members)
    };
    assert!(left.is_empty(), "{left:?}");
    assert!(!away.member_runs());
}

#[test]
fn a_member_inside_the_group_is_ended_with_or_without_the_flag() {
    for flag in [false, true] {
        let session = Leaderless::start("in-the-group");
        assert!(session.member_runs());
        let mut launcher = SystemLauncher::with_grace_ms(200).with_end_leftovers(flag);
        let swept = sweep_abandoned(&session.group, &mut launcher);
        assert_eq!(ended_pids(&swept.members), [session.member], "flag {flag}");
        assert!(!session.member_runs(), "flag {flag}");
    }
}

const OWNER_DIR: &str = "KONDUCTOR_TEST_SWEEP_OWNER_DIR";

/// The owner of the next test: this test binary run again. It launches a session through the real launcher, writes the
/// group that the launcher recorded, and lets the session go. A normal run of the suite has no [`OWNER_DIR`], and this
/// test returns at once.
#[test]
fn owner_process_for_the_sweep_test() {
    let Some(dir) = std::env::var_os(OWNER_DIR) else {
        return;
    };
    let dir = std::path::PathBuf::from(dir);
    let script = dir.join("session.sh");
    let args = vec![script.display().to_string()];
    SystemLauncher::with_grace_ms(300).launch(
        &Launch {
            program: "sh",
            args: &args,
            cwd: dir.to_str().unwrap(),
            time_limit_ms: 120_000,
            keep_output_bytes: 1000,
            keep_head_bytes: 0,
        },
        &mut |group| {
            let text = format!(
                "{}\n{}\n{}\n",
                group.pgid,
                group.started,
                group.marker.as_deref().unwrap_or("")
            );
            fs::write(dir.join("group.tmp"), text).map_err(|why| why.to_string())?;
            fs::rename(dir.join("group.tmp"), dir.join("group")).map_err(|why| why.to_string())?;
            // The session is waiting for this. It starts only after its group is on record.
            let mut go = OpenOptions::new()
                .write(true)
                .open(dir.join("go"))
                .map_err(|why| why.to_string())?;
            go.write_all(b"go\n").map_err(|why| why.to_string())
        },
    );
}

/// What ends the owner, the session and the member of the next test when it ends, passed or not.
struct Cleanup {
    owner: Child,
    group: Option<u32>,
    member: Option<Identity>,
    hold: Option<File>,
}

impl Drop for Cleanup {
    fn drop(&mut self) {
        self.hold.take();
        let _ = self.owner.kill();
        let _ = self.owner.wait();
        // Only while the member is still the process that was started, so a number that was given to another process
        // after the sweep ended and reaped it is not signalled.
        if let Some(member) = &self.member {
            if member.is_running() {
                member.kill(false);
                if let Some(pgid) = self.group {
                    kill(pgid, true);
                }
            }
        }
    }
}

#[test]
fn the_sweep_ends_the_member_after_the_owner_and_the_leader_were_killed() {
    let dir = TempDir::new("sweep-owner");
    for name in ["ready", "hold", "go"] {
        let made = Command::new("mkfifo")
            .arg(dir.path().join(name))
            .status()
            .expect("mkfifo");
        assert!(made.success(), "mkfifo {name}");
    }
    let path = |name: &str| dir.path().join(name).display().to_string();
    dir.write(
        "member.sh",
        format!(
            "trap '' TERM\necho $$ > '{}'\nread _ < '{}'\n",
            path("ready"),
            path("hold")
        )
        .as_bytes(),
    );
    dir.write(
        "session.sh",
        format!(
            "read _ < '{}'\nsh '{}' &\nwait\n",
            path("go"),
            path("member.sh")
        )
        .as_bytes(),
    );
    let owner = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "owner_process_for_the_sweep_test",
            "--nocapture",
            "--test-threads=1",
        ])
        .env(OWNER_DIR, dir.path())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .expect("start the owner");
    let mut cleanup = Cleanup {
        owner,
        group: None,
        member: None,
        hold: None,
    };

    // The member says its number once it ignores `TERM`. The session starts only after its group was written, so the
    // file is there when the fifo says so.
    let said = read_fifo(&dir.path().join("ready"), READY_DEADLINE);
    let member: u32 = said.trim().parse().expect("the member's number");
    cleanup.member = Some(Identity::of(member));
    cleanup.hold = Some(open_fifo_writer(&dir.path().join("hold"), READY_DEADLINE));
    let text = fs::read_to_string(dir.path().join("group")).expect("the recorded group");
    let mut lines = text.lines();
    let pgid: u32 = lines.next().unwrap().parse().unwrap();
    cleanup.group = Some(pgid);
    let group = ProcessGroup {
        pgid,
        started: lines.next().unwrap().to_string(),
        deadline_ms: None,
        marker: Some(lines.next().unwrap().to_string()),
    };
    assert!(is_marker(group.marker.as_deref().unwrap()));

    // The owner goes with KILL, and then the leader of the session, as in a crash that takes the whole machine's
    // processes of a user. Nothing of the owner runs again.
    cleanup.owner.kill().expect("kill the owner");
    cleanup.owner.wait().expect("reap the owner");
    kill(pgid, false);
    assert!(running(member), "the member runs on");
    // The leader has to be gone, not only killed: a zombie that nobody has reaped yet still has its start time, and the
    // group would match. Where nothing reaps it (a container with no init), the group step ends the group, and the
    // member goes with it.
    let until = Instant::now() + Duration::from_secs(5);
    while std::path::Path::new(&format!("/proc/{pgid}")).exists() && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(5));
    }
    let leader_gone = !std::path::Path::new(&format!("/proc/{pgid}")).exists();
    let swept = sweep_abandoned(&group, &mut SystemLauncher::with_grace_ms(200));
    let ended = ended_pids(&swept.members);
    if leader_gone {
        assert!(
            ended.contains(&member),
            "{:?}; the member now: {:?}, {:?}; the group step said {:?}",
            swept.members,
            ProcTable::new().info(member),
            ProcTable::new().environ(member),
            swept.group
        );
    } else {
        assert_eq!(swept.group, SweepResult::Ended);
    }
    assert!(!running(member));
}

#[test]
#[should_panic(expected = "nothing was written")]
fn a_fifo_that_nobody_writes_fails_the_test_and_does_not_hang_it() {
    let dir = TempDir::new("silent-fifo");
    let silent = dir.path().join("silent");
    let made = Command::new("mkfifo")
        .arg(&silent)
        .status()
        .expect("mkfifo");
    assert!(made.success());
    read_fifo(&silent, Duration::from_millis(200));
}

#[test]
fn a_guard_does_not_signal_a_process_that_is_not_the_one_it_recorded() {
    let bystander = Decoy::sleeping(&[]);
    // The number is the bystander's, and the record is of another process that had it before.
    let stale = Identity::stale(bystander.pid());
    assert!(!stale.is_running());
    stale.kill(false);
    stale.kill(true);
    assert!(
        running(bystander.pid()),
        "the guard signalled a process that is not the one it recorded"
    );
    // A record made of the process itself does signal it.
    let own = Identity::of(bystander.pid());
    assert!(own.is_running());
}

// --- the real table, read directly, with processes that the test starts ----------------------------------------------

fn effective_user() -> u32 {
    rustix::process::geteuid().as_raw()
}

fn waits() -> Waits {
    Waits {
        grace: Duration::from_millis(300),
        after_kill: Duration::from_secs(2),
        poll: Duration::from_millis(20),
    }
}

#[test]
fn the_real_table_reads_a_process_it_did_not_start_as_the_process_it_is() {
    let decoy = Decoy::sleeping(&[]);
    let mut table = ProcTable::new();
    assert!(table.covered().is_ok());
    // The name is the new program's only once the kernel has finished the start, so it is read until it is, with a deadline.
    let until = Instant::now() + READY_DEADLINE;
    let info = loop {
        let info = table.info(decoy.pid()).expect("the process is there");
        if info.name == "sleep" {
            break info;
        }
        assert!(Instant::now() < until, "{info:?}");
        std::thread::sleep(Duration::from_millis(5));
    };
    // The parent is the field after the state, not the group: the decoy leads a group of its own.
    assert_eq!(info.ppid, std::process::id());
    assert_ne!(info.ppid, decoy.pid());
    assert_eq!(info.uid, effective_user());
    assert_eq!(table.own_uid(), effective_user());
    assert_eq!(table.own_pid(), std::process::id());
    assert_eq!(info.name, "sleep");
    assert!(info.start.starts_with("linux:"), "{}", info.start);
    assert!(matches!(info.state, 'S' | 'R'), "{}", info.state);
    // The parent can be read too, and it is this test binary.
    assert_eq!(
        table.info(std::process::id()).map(|own| own.ppid),
        Some(std::os::unix::process::parent_id())
    );
    assert!(table.pids().contains(&decoy.pid()));
}

#[test]
fn the_real_table_says_gone_for_a_process_that_does_not_exist() {
    // Above `pid_max`, so no process has it.
    let nobody = 4_000_000;
    let mut table = ProcTable::new();
    assert_eq!(table.info(nobody), None);
    assert_eq!(table.environ(nobody), Environ::Gone);
    assert!(matches!(table.hold(nobody), Hold::Gone));
}

#[test]
fn an_environment_longer_than_the_cap_is_unreadable_and_one_below_it_is_read() {
    let marker = new_marker().unwrap();
    let big = "x".repeat(100_000);
    // Three values of 100 kB are more than 256 KiB together, and no one value is more than the system allows.
    let long = Decoy::sleeping(&[
        (MARKER_VAR, &marker),
        ("PAD_ONE", &big),
        ("PAD_TWO", &big),
        ("PAD_THREE", &big),
    ]);
    let short = Decoy::sleeping(&[(MARKER_VAR, &marker), ("PAD_ONE", &big), ("PAD_TWO", &big)]);
    let mut table = ProcTable::new();
    // A process that was just started has no environment to read for a moment after its start (the kernel sets it up
    // after the start returns), so each read is repeated until it is what the process was given, with a deadline.
    let until = Instant::now() + READY_DEADLINE;
    loop {
        let long_read = table.environ(long.pid());
        let short_read = table.environ(short.pid());
        let short_whole = matches!(&short_read, Environ::Entries(bytes) if bytes.len() > 200_000);
        if long_read == Environ::Unreadable && short_whole {
            break;
        }
        assert!(Instant::now() < until, "{long_read:?}");
        std::thread::sleep(Duration::from_millis(5));
    }
    // The sweep counts the long one as unreadable, never signals it, and ends the short one.
    let result = end_members_with(&mut ProcTable::new(), &marker, 0, true, waits());
    let MemberEnd::Ended {
        ended, unreadable, ..
    } = result
    else {
        panic!("{result:?}")
    };
    assert_eq!(
        ended.iter().map(|one| one.pid).collect::<Vec<_>>(),
        [short.pid()]
    );
    assert!(unreadable >= 1);
    assert!(running(long.pid()));
}

/// The test binary run again, as a process that has made itself non-dumpable, so its environment cannot be read by
/// anyone else. A normal run of the suite has no [`NON_DUMPABLE_DIR`], and this test returns at once.
const NON_DUMPABLE_DIR: &str = "KONDUCTOR_TEST_NON_DUMPABLE_DIR";

#[test]
fn non_dumpable_process_for_the_real_table_test() {
    let Some(dir) = std::env::var_os(NON_DUMPABLE_DIR) else {
        return;
    };
    rustix::process::set_dumpable_behavior(rustix::process::DumpableBehavior::NotDumpable)
        .expect("make this process non-dumpable");
    let dir = std::path::PathBuf::from(dir);
    fs::write(dir.join("pid.tmp"), std::process::id().to_string()).unwrap();
    fs::rename(dir.join("pid.tmp"), dir.join("pid")).unwrap();
    // Held until the test that started this ends it.
    let mut hold = File::open(dir.join("hold")).unwrap();
    let _ = std::io::Read::read(&mut hold, &mut [0u8; 1]);
}

/// A child that is ended and reaped when the value is dropped.
struct Child1(Child);

impl Drop for Child1 {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn a_non_dumpable_process_is_unreadable_and_never_signalled() {
    let marker = new_marker().unwrap();
    let dir = TempDir::new("non-dumpable");
    let made = Command::new("mkfifo")
        .arg(dir.path().join("hold"))
        .status()
        .expect("mkfifo");
    assert!(made.success());
    let child = Child1(
        Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "non_dumpable_process_for_the_real_table_test",
                "--nocapture",
                "--test-threads=1",
            ])
            .env(NON_DUMPABLE_DIR, dir.path())
            .env(MARKER_VAR, &marker)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("start the process"),
    );
    let pid = child.0.id();
    // The helper writes its number once it is non-dumpable. The file is polled with a deadline.
    let until = Instant::now() + READY_DEADLINE;
    while !dir.path().join("pid").is_file() {
        assert!(
            Instant::now() < until,
            "the process never became non-dumpable"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    let hold = open_fifo_writer(&dir.path().join("hold"), READY_DEADLINE);

    let mut table = ProcTable::new();
    // The owner of its entry in `/proc` stays this user, and only the environment is refused: `EACCES`, not "gone".
    assert_eq!(table.info(pid).map(|info| info.uid), Some(effective_user()));
    assert_eq!(table.environ(pid), Environ::Unreadable);
    let result = end_members_with(&mut ProcTable::new(), &marker, 0, true, waits());
    let MemberEnd::Ended {
        ended, unreadable, ..
    } = result
    else {
        panic!("{result:?}")
    };
    assert!(ended.is_empty(), "{ended:?}");
    assert!(unreadable >= 1);
    assert!(running(pid), "an unreadable process was signalled");
    drop(hold);
}

#[test]
fn a_held_process_is_signalled_by_the_signal_that_was_asked_for() {
    let mut table = ProcTable::new();
    let mut by_term = Decoy::sleeping(&[]);
    let mut by_kill = Decoy::sleeping(&[]);
    for (decoy, signal, expected) in [
        (&mut by_term, Signal::Term, 15),
        (&mut by_kill, Signal::Kill, 9),
    ] {
        let Hold::Held(held) = table.hold(decoy.pid()) else {
            panic!("the process could not be held")
        };
        // On this kernel the process is pinned by a pidfd and not named by its number.
        assert!(held.is_pidfd());
        table.send(&held, signal).expect("send the signal");
        assert_eq!(decoy.exit_signal(Duration::from_secs(10)), Some(expected));
    }
}

/// The test binary run again, as a process that has no file descriptor left to open. A normal run of the suite has no
/// [`LIMITED_PID`], and this test returns at once.
const LIMITED_PID: &str = "KONDUCTOR_TEST_LIMITED_DESCRIPTORS_PID";

#[test]
fn process_without_descriptors_for_the_real_table_test() {
    let Some(pid) = std::env::var(LIMITED_PID)
        .ok()
        .and_then(|text| text.parse::<u32>().ok())
    else {
        return;
    };
    let mut table = ProcTable::new();
    // Only the three standard descriptors may be open, so a `pidfd_open` fails with `EMFILE`.
    let mut limit = rustix::process::getrlimit(rustix::process::Resource::Nofile);
    limit.current = Some(3);
    rustix::process::setrlimit(rustix::process::Resource::Nofile, limit).expect("lower the limit");
    match table.hold(pid) {
        Hold::Busy(why) => assert!(why.contains("pidfd_open"), "{why}"),
        Hold::Gone => panic!("the process is there"),
        // Signalled by its number: the process would be named by a number that may be reused.
        Hold::Held(held) => panic!("held, by a pidfd: {}", held.is_pidfd()),
    }
}

#[test]
fn a_process_that_cannot_be_held_for_want_of_descriptors_is_busy_and_not_held_by_its_number() {
    let target = Decoy::sleeping(&[]);
    let child = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "process_without_descriptors_for_the_real_table_test",
            "--nocapture",
            "--test-threads=1",
        ])
        .env(LIMITED_PID, target.pid().to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("start the process");
    let mut child = Child1(child);
    let until = Instant::now() + READY_DEADLINE;
    let status = loop {
        if let Some(status) = child.0.try_wait().expect("wait") {
            break status;
        }
        assert!(Instant::now() < until, "the process did not end");
        std::thread::sleep(Duration::from_millis(5));
    };
    assert!(status.success(), "{status:?}");
}

/// The test binary run again, as the process that sweeps: it ends what carries the marker it was started with.
const SWEEPER_MARKER_DIR: &str = "KONDUCTOR_TEST_SWEEPER_ANCESTOR";

#[test]
fn sweeper_process_for_the_ancestor_test() {
    if std::env::var_os(SWEEPER_MARKER_DIR).is_none() {
        return;
    }
    let marker = std::env::var(MARKER_VAR).expect("the marker");
    let result = end_members_with(&mut ProcTable::new(), &marker, 0, true, waits());
    assert!(matches!(result, MemberEnd::Ended { .. }), "{result:?}");
}

/// A guard that closes the fifo and ends a child and its group.
struct SessionGuard {
    child: Child,
    hold: Option<File>,
}

impl Drop for SessionGuard {
    fn drop(&mut self) {
        self.hold.take();
        // The child has not been waited for, so its number is still its own.
        kill(self.child.id(), true);
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
fn the_sweeper_and_the_shell_it_runs_under_are_spared_and_a_sibling_is_ended() {
    let marker = new_marker().unwrap();
    let dir = TempDir::new("ancestor");
    for name in ["ready", "hold"] {
        let made = Command::new("mkfifo")
            .arg(dir.path().join(name))
            .status()
            .expect("mkfifo");
        assert!(made.success());
    }
    let path = |name: &str| dir.path().join(name).display().to_string();
    // The shell carries the marker, starts a sibling that carries it too, runs the sweeper as its child and, when the
    // sweeper is done, says so and waits. The shell is an ancestor of the sweeper, the sibling is not.
    let script = dir.write(
        "shell.sh",
        format!(
            "sleep 120 &\necho $! > '{pid}'\n'{exe}' --exact sweeper_process_for_the_ancestor_test --nocapture --test-threads=1 > /dev/null 2>&1\necho done > '{ready}'\nread _ < '{hold}'\n",
            pid = path("sibling"),
            exe = std::env::current_exe().unwrap().display(),
            ready = path("ready"),
            hold = path("hold"),
        )
        .as_bytes(),
    );
    let child = Command::new("sh")
        .arg(&script)
        .env(MARKER_VAR, &marker)
        .env(SWEEPER_MARKER_DIR, "1")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .expect("start the shell");
    let shell = child.id();
    let mut guard = SessionGuard { child, hold: None };
    read_fifo(&dir.path().join("ready"), READY_DEADLINE);
    guard.hold = Some(open_fifo_writer(&dir.path().join("hold"), READY_DEADLINE));
    let sibling: u32 = fs::read_to_string(dir.path().join("sibling"))
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    assert!(
        running(shell),
        "the shell that the sweeper runs under was ended"
    );
    assert!(!running(sibling), "the sibling was left running");
}
