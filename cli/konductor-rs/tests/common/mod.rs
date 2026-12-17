// SPDX-License-Identifier: Apache-2.0
//! Helpers that more than one end-to-end test file uses. Linux only: they read `/proc`, and every file that includes
//! this module gates the include on Linux.

use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

/// A process that leads a group of its own, as a session does, and is reaped as soon as it ends, so that a sweep that
/// ends it finds its group empty. It is ended when the value is dropped, while it is still the process that was started.
pub struct Leader {
    pub pid: u32,
    reaped: Arc<AtomicBool>,
    reaper: Option<std::thread::JoinHandle<()>>,
}

impl Leader {
    pub fn start() -> Leader {
        let mut child = Command::new("sleep")
            .arg("60")
            .process_group(0)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("start the leader");
        let pid = child.id();
        let reaped = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&reaped);
        let reaper = std::thread::spawn(move || {
            let _ = child.wait();
            flag.store(true, Ordering::SeqCst);
        });
        Leader {
            pid,
            reaped,
            reaper: Some(reaper),
        }
    }

    /// The start time that the run state records for the group: the boot and field 22 of its stat line.
    pub fn started(&self) -> String {
        let boot = std::fs::read_to_string("/proc/sys/kernel/random/boot_id").unwrap();
        let stat = std::fs::read_to_string(format!("/proc/{}/stat", self.pid)).unwrap();
        let after = &stat[stat.rfind(')').unwrap() + 1..];
        let ticks = after.split_whitespace().nth(19).unwrap();
        format!("linux:{}:{ticks}", boot.trim())
    }
}

impl Drop for Leader {
    fn drop(&mut self) {
        if !self.reaped.load(Ordering::SeqCst) {
            let _ = Command::new("/bin/kill")
                .args(["-KILL", &self.pid.to_string()])
                .output();
        }
        if let Some(reaper) = self.reaper.take() {
            let _ = reaper.join();
        }
    }
}
