// SPDX-License-Identifier: Apache-2.0
//! Real processes for the tests of the member step: a session whose leader was killed while a member ignores `TERM`,
//! and processes that must survive a sweep. Every process is held by a guard that ends it when the value is dropped, so a
//! test that fails leaks nothing. No test waits for time to pass: a process says it is ready by writing to a fifo, and
//! the test reads it. A read of a fifo has a deadline, so a process that never writes fails the test instead of hanging it,
//! and the guards run. A guard signals a process only while it is still the process that was started: the pid could have
//! been given to another process after the sweep ended and reaped the first.

use std::fs::{self, File, OpenOptions};
use std::io::Read;
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use workflow_adapters::members::{ProcTable, ProcessTable};
use workflow_adapters::SystemLauncher;
use workflow_core::ports::{ProcessGroup, MARKER_VAR};

use super::TempDir;

/// How long a test waits for a process to say that it is ready.
pub const READY_DEADLINE: Duration = Duration::from_secs(15);

/// Reads a fifo to its end. The open does not block, and neither does a read: the fifo is polled until a writer has
/// written and closed, or until `deadline` has passed, which panics.
pub fn read_fifo(path: &Path, deadline: Duration) -> String {
    let until = Instant::now() + deadline;
    let mut fifo = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NONBLOCK)
        .open(path)
        .expect("open the fifo");
    let mut bytes = Vec::new();
    loop {
        let mut chunk = [0u8; 256];
        match fifo.read(&mut chunk) {
            // No writer yet, or the writer is done: it is done once something was read.
            Ok(0) if !bytes.is_empty() => break,
            Ok(0) => {}
            Ok(n) => bytes.extend_from_slice(&chunk[..n]),
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {}
            Err(error) => panic!("read {}: {error}", path.display()),
        }
        assert!(
            Instant::now() < until,
            "nothing was written to {} within {deadline:?}",
            path.display()
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

/// Opens the write end of a fifo once a reader has it open, or panics after `deadline`.
pub fn open_fifo_writer(path: &Path, deadline: Duration) -> File {
    let until = Instant::now() + deadline;
    loop {
        // A non-blocking open for writing fails with ENXIO while no reader has the fifo open.
        match OpenOptions::new()
            .write(true)
            .custom_flags(libc::O_NONBLOCK)
            .open(path)
        {
            Ok(file) => return file,
            Err(error) if error.raw_os_error() == Some(libc::ENXIO) => {}
            Err(error) => panic!("open {}: {error}", path.display()),
        }
        assert!(
            Instant::now() < until,
            "nobody read {} within {deadline:?}",
            path.display()
        );
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// Whether `pid` is a process that can still run: it exists and is not a zombie.
pub fn running(pid: u32) -> bool {
    let Ok(stat) = fs::read(format!("/proc/{pid}/stat")) else {
        return false;
    };
    let stat = String::from_utf8_lossy(&stat);
    let state = stat
        .rfind(')')
        .and_then(|close| stat[close + 1..].trim_start().chars().next());
    !matches!(state, None | Some('Z' | 'X' | 'x'))
}

/// Sends `KILL` to `pid`, or to the group `pid` when `group` is set.
pub fn kill(pid: u32, group: bool) {
    let target = if group {
        format!("-{pid}")
    } else {
        pid.to_string()
    };
    let _ = Command::new("kill")
        .args(["-KILL", "--", &target])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

/// A process as it was when the test started it: its number and its start time.
#[derive(Clone)]
pub struct Identity {
    pid: u32,
    start: Option<String>,
}

impl Identity {
    pub fn of(pid: u32) -> Identity {
        Identity {
            pid,
            start: ProcTable::new().info(pid).map(|info| info.start),
        }
    }

    /// An identity for `pid` with a start time that no process has: the number after it was given to another process.
    pub fn stale(pid: u32) -> Identity {
        Identity {
            pid,
            start: Some("linux:stale".to_string()),
        }
    }

    /// Whether the process with this number is still the one that was recorded and can run.
    pub fn is_running(&self) -> bool {
        let now = ProcTable::new().info(self.pid).map(|info| info.start);
        self.start.is_some() && now == self.start && running(self.pid)
    }

    /// Sends `KILL` to the process, only while it is the one that was recorded. With `group`, to its group.
    pub fn kill(&self, group: bool) {
        if self.is_running() {
            kill(self.pid, group);
        }
    }
}

/// A child that is killed and reaped when the value is dropped.
struct KillOnDrop(Option<Child>);

impl Drop for KillOnDrop {
    fn drop(&mut self) {
        if let Some(child) = &mut self.0 {
            // The child leads a group of its own and has not been waited for, so the number is still its own: the group
            // goes with it, and so does a member that is blocked on a fifo.
            kill(child.id(), true);
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

/// A process that runs until the value is dropped. It is its own group leader, so it is not in the group of the test.
pub struct Decoy {
    pid: u32,
    identity: Identity,
    /// The child, until a thread was given it to reap.
    child: Option<Child>,
    reaper: Option<std::thread::JoinHandle<()>>,
    _dir: Option<TempDir>,
}

impl Decoy {
    /// `sleep 120` with the given environment variables added.
    pub fn sleeping(env: &[(&str, &str)]) -> Decoy {
        let mut command = Command::new("sleep");
        command.arg("120");
        Decoy::spawn(command, env, None)
    }

    /// Like [`Decoy::sleeping`], and reaped as soon as it ends. A sweep that ends the leader of a group waits for the
    /// group to be empty, and a zombie is still in it, so a leader that the test started needs a reaper, as the
    /// launcher is for the process it starts.
    pub fn sleeping_and_reaped(env: &[(&str, &str)]) -> Decoy {
        let mut decoy = Decoy::sleeping(env);
        let mut child = decoy.child.take().expect("the child");
        decoy.reaper = Some(std::thread::spawn(move || {
            let _ = child.wait();
        }));
        decoy
    }

    /// A process that built a new environment (`env -i`), given the environment variables to start with. It does not
    /// carry them. It is not returned before it says that it runs without them, so a sweep never sees it in the moment
    /// before `env` has run.
    pub fn with_a_new_environment(env: &[(&str, &str)]) -> Decoy {
        let dir = TempDir::new("decoy");
        let ready = dir.path().join("ready");
        let made = Command::new("mkfifo").arg(&ready).status().expect("mkfifo");
        assert!(made.success(), "mkfifo");
        let mut command = Command::new("env");
        command
            .args(["-i", "sh", "-c", "echo > \"$0\"; exec sleep 120"])
            .arg(&ready);
        let mut decoy = Decoy::spawn(command, env, Some(dir));
        read_fifo(&ready, READY_DEADLINE);
        // The process image changed after the start, so the start time to remember is the one it has now.
        decoy.identity = Identity::of(decoy.pid);
        decoy
    }

    fn spawn(mut command: Command, env: &[(&str, &str)], dir: Option<TempDir>) -> Decoy {
        command
            .envs(env.iter().copied())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .process_group(0);
        let child = command.spawn().expect("start a decoy");
        let pid = child.id();
        Decoy {
            pid,
            identity: Identity::of(pid),
            child: Some(child),
            reaper: None,
            _dir: dir,
        }
    }

    pub fn pid(&self) -> u32 {
        self.pid
    }

    /// The signal that ended the process, once it has ended. Waits for it, and panics if it still runs after `deadline`.
    pub fn exit_signal(&mut self, deadline: Duration) -> Option<i32> {
        let until = Instant::now() + deadline;
        let child = self.child.as_mut().expect("a child that is not reaped");
        loop {
            if let Some(status) = child.try_wait().expect("wait") {
                return status.signal();
            }
            assert!(Instant::now() < until, "the process did not end");
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

impl Drop for Decoy {
    fn drop(&mut self) {
        if let Some(child) = &mut self.child {
            // The child has not been waited for, so its number is still its own.
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Some(reaper) = self.reaper.take() {
            self.identity.kill(false);
            let _ = reaper.join();
        }
    }
}

/// A session that lost its leader. The leader was a shell started as the leader of its own group, with the marker in its
/// environment. It started a member, a shell that ignores `TERM` and then waits on a fifo, and was killed with `KILL`
/// and reaped. What is left is a group that exists with no leader, and a member that carries the marker.
pub struct Leaderless {
    /// The group as a launch would have recorded it, with the marker.
    pub group: ProcessGroup,
    pub marker: String,
    pub member: u32,
    member_identity: Identity,
    /// The write end of the fifo that the member waits on. Dropping it lets the member end by itself.
    hold: Option<File>,
    _dir: TempDir,
}

impl Leaderless {
    pub fn start(label: &str) -> Leaderless {
        let marker = workflow_adapters::members::new_marker().expect("a marker");
        Leaderless::start_with(label, &marker)
    }

    /// Like [`Leaderless::start`], with the given marker.
    pub fn start_with(label: &str, marker: &str) -> Leaderless {
        let dir = TempDir::new(label);
        let (ready, hold) = (dir.path().join("ready"), dir.path().join("hold"));
        for fifo in [&ready, &hold] {
            let made = Command::new("mkfifo").arg(fifo).status().expect("mkfifo");
            assert!(made.success(), "mkfifo {}", fifo.display());
        }
        // The member sets `trap '' TERM` first and says its number only then, so a number on the fifo means that it
        // already ignores `TERM`. `read` is a builtin, so the member does not change image after that.
        let member = dir.write(
            "member.sh",
            format!(
                "trap '' TERM\necho $$ > '{}'\nread _ < '{}'\n",
                ready.display(),
                hold.display()
            )
            .as_bytes(),
        );
        let leader = dir.write(
            "leader.sh",
            format!("sh '{}' &\nwait\n", member.display()).as_bytes(),
        );
        let leader = Command::new("sh")
            .arg(&leader)
            .env(MARKER_VAR, marker)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .process_group(0)
            .spawn()
            .expect("start the leader");
        let leader_pid = leader.id();
        // From here a failed test drops this and ends the leader, and the group with it.
        let mut leader = KillOnDrop(Some(leader));
        let group_guard = Identity::of(leader_pid);
        let said = read_fifo(&ready, READY_DEADLINE);
        let member: u32 = said.trim().parse().expect("the member's number");
        let member_identity = Identity::of(member);
        let hold = open_fifo_writer(&hold, READY_DEADLINE);
        let mut group = SystemLauncher::identify(leader_pid).expect("the leader's identity");
        group.marker = Some(marker.to_string());
        // The leader goes with KILL and is reaped, so the group exists with no leader and the member runs on.
        let mut reaped = leader.0.take().expect("the leader");
        reaped.kill().expect("kill the leader");
        reaped.wait().expect("reap the leader");
        drop(group_guard);
        Leaderless {
            group,
            marker: marker.to_string(),
            member,
            member_identity,
            hold: Some(hold),
            _dir: dir,
        }
    }

    pub fn member_runs(&self) -> bool {
        running(self.member)
    }
}

impl Drop for Leaderless {
    fn drop(&mut self) {
        self.hold.take();
        // The member is the process that was recorded, or it has ended and its number is not touched. The group is only
        // signalled while that member is there to be in it.
        if self.member_identity.is_running() {
            self.member_identity.kill(false);
            kill(self.group.pgid, true);
        }
    }
}
