// SPDX-License-Identifier: Apache-2.0
//! The clocks: the system clock, and a clock the fake harness moves forward to stand for the time a session took.

use std::cell::Cell;
use std::sync::OnceLock;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use workflow_core::ports::Clock;

/// The system's wall clock. It stamps the run state. The harness decides whether a session timed out, and the stamps are
/// only information about how long a stage took, so a clock that is set back or forward cannot block a stage. The
/// launcher does not use this clock for a real session's time limit: it times the deadline with a monotonic clock
/// (`std::time::Instant`).
#[derive(Debug, Default, Clone, Copy)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now_ms(&self) -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |elapsed| {
                u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX)
            })
    }

    fn pause(&self, ms: u64) {
        std::thread::sleep(std::time::Duration::from_millis(ms));
    }

    /// Counted on the monotonic clock of the system from the first time any code asks.
    fn monotonic_ms(&self) -> u64 {
        static BEGUN: OnceLock<MonotonicClock> = OnceLock::new();
        BEGUN.get_or_init(MonotonicClock::start).now_ms()
    }
}

/// Milliseconds since this clock was made, counted on the monotonic clock of the system. A suspend or a step of the
/// wall clock does not change it by more than the time that passed, and nothing a harness adds reaches it. The total
/// time of the checks of a run is counted on it, from the start of the run.
#[derive(Debug, Clone, Copy)]
pub struct MonotonicClock {
    begun: Instant,
}

impl MonotonicClock {
    pub fn start() -> MonotonicClock {
        MonotonicClock {
            begun: Instant::now(),
        }
    }
}

impl Clock for MonotonicClock {
    fn now_ms(&self) -> u64 {
        u64::try_from(self.begun.elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    fn pause(&self, ms: u64) {
        std::thread::sleep(std::time::Duration::from_millis(ms));
    }
}

/// The system clock plus the simulated time the fake harness adds, so a scripted session of 31 minutes ends at once
/// and still reads as 31 minutes to the runner.
#[derive(Debug, Default)]
pub struct SimulatedClock {
    added_ms: Cell<u64>,
    /// Whether [`Clock::pause`] sleeps. The default moves forward at once, which a test wants.
    sleeps: bool,
}

impl SimulatedClock {
    /// A clock whose pause really sleeps, for a run that a person is waited for in: only the time that a harness adds is
    /// simulated.
    pub fn sleeping() -> SimulatedClock {
        SimulatedClock {
            sleeps: true,
            ..SimulatedClock::default()
        }
    }

    pub fn advance(&self, ms: u64) {
        self.added_ms.set(self.added_ms.get().saturating_add(ms));
    }
}

impl Clock for SimulatedClock {
    fn now_ms(&self) -> u64 {
        SystemClock.now_ms().saturating_add(self.added_ms.get())
    }

    fn monotonic_ms(&self) -> u64 {
        SystemClock
            .monotonic_ms()
            .saturating_add(self.added_ms.get())
    }

    /// Moves forward at once, so the wait of a gate takes no time, unless the clock was made with
    /// [`SimulatedClock::sleeping`].
    fn pause(&self, ms: u64) {
        if self.sleeps {
            std::thread::sleep(std::time::Duration::from_millis(ms));
        } else {
            self.advance(ms);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_default_simulated_clock_pauses_at_once_and_a_sleeping_one_takes_the_time() {
        let instant = SimulatedClock::default();
        let begun = SystemClock.monotonic_ms();
        instant.pause(60_000);
        assert!(SystemClock.monotonic_ms() - begun < 5_000);
        assert!(instant.monotonic_ms() >= 60_000);
        let sleeping = SimulatedClock::sleeping();
        let before = sleeping.monotonic_ms();
        let begun = SystemClock.monotonic_ms();
        sleeping.pause(40);
        assert!(SystemClock.monotonic_ms() - begun >= 40);
        // Time that really passed is counted once, and nothing is added to it.
        assert!(sleeping.monotonic_ms() - before < 5_000);
    }
}
