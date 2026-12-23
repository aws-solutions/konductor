// SPDX-License-Identifier: Apache-2.0
//! The answers that the canvas route gives to the gates of the run this server started.
//!
//! The route and the runner of the run meet in one place, the [`GateBox`]. A gate that waits for a person opens a slot in
//! it. The route checks an answer against that slot and leaves it there, and the runner takes it at its next look. Both
//! sides work under one lock, so an answer is applied or refused, never both: the route either sees its answer taken, or
//! withdraws it. A stop wins over an answer that the runner has not taken: the slot holds the stop marker of its run,
//! and both sides look at it under the lock before an answer is left or taken. A text that a person typed passes through
//! here to the runner and nowhere else. It is held in memory until it is taken, and no path, message or log line of this
//! module holds it.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use workflow_core::limits::GATE_LOOK_MS;
use workflow_core::model::{Gate, GateKind};
use workflow_core::ports::{GateAnswer, GateAnswers, GateAsk, GateOpen, GatePoll};
use workflow_core::runner::answer_is_good;

use crate::fake_harness::ScriptAnswers;
use crate::stop::StopMarker;

/// How long the route waits for the runner to take an answer it has left. The runner looks every
/// [`GATE_LOOK_MS`] milliseconds, so a runner that is alive takes it at once. One that has stopped looking never does,
/// and the route withdraws the answer after this time.
pub(super) const TAKE_WAIT: Duration = Duration::from_secs(5);

/// An answer that the route has left. `taken` is set by the runner under the lock when it takes the answer, so the route
/// knows its answer was applied even when the gate has opened again for the next pass by the time the route looks.
struct Offered {
    answer: GateAnswer,
    taken: Arc<AtomicBool>,
}

/// The gate that waits, with what the route needs to check an answer against it.
struct Slot {
    /// Which opening of a gate this is: every opening has its own, so a gate that asks again is another slot.
    id: u64,
    run_id: String,
    stage: String,
    iteration: u32,
    gate: Gate,
    outcome: Option<String>,
    outputs: Vec<(String, String)>,
    /// An answer that the route has left and the runner has not taken.
    pending: Option<Offered>,
    /// Whether the runner has taken an answer. A gate takes one: the first good answer wins.
    answered: bool,
    /// The marker that asks the run to stop. A slot of a run that was asked to stop takes no answer.
    stop: Option<StopMarker>,
}

impl Slot {
    fn stopped(&self) -> bool {
        self.stop.as_ref().is_some_and(StopMarker::is_requested)
    }
}

struct Inner {
    slot: Mutex<Option<Slot>>,
    changed: Condvar,
    opened: AtomicU64,
}

/// The slot that the route and the runner of a run share.
#[derive(Clone)]
pub struct GateBox {
    inner: Arc<Inner>,
}

impl Default for GateBox {
    fn default() -> GateBox {
        GateBox::new()
    }
}

/// What the body of the answer route said, once its shape is known. It has no `Debug`, so no line can print the text.
pub(super) enum Body {
    Review {
        decision: String,
        note: Option<String>,
    },
    Input {
        answers: BTreeMap<String, String>,
    },
}

/// Why the route could not leave an answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Refusal {
    /// The stage is not waiting for an answer here, or it stopped waiting before the answer was taken.
    NotWaiting,
    /// The body has the shape of the other kind of gate.
    Shape,
    /// The answer fails the checks of the gate.
    Answer,
}

impl GateBox {
    pub fn new() -> GateBox {
        GateBox {
            inner: Arc::new(Inner {
                slot: Mutex::new(None),
                changed: Condvar::new(),
                opened: AtomicU64::new(0),
            }),
        }
    }

    /// The source of answers for the gates of `run_id`. `script` is the fake harness's script, when there is one: it
    /// answers a gate that it does not defer, and a deferred gate, or any gate on a real harness, waits for the route.
    pub fn for_run(&self, run_id: &str, script: Option<ScriptAnswers>) -> CanvasAnswers {
        CanvasAnswers {
            shared: self.clone(),
            run_id: run_id.to_string(),
            script,
            interrupt: None,
            stop: None,
        }
    }

    fn lock(&self) -> MutexGuard<'_, Option<Slot>> {
        self.inner
            .slot
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// Checks `body` against the gate that waits, leaves the answer for the runner, and waits up to `wait` until the
    /// runner has taken it. A stop, the end of the run or the end of the time withdraws it, and the answer is
    /// [`Refusal::NotWaiting`].
    pub(super) fn offer(
        &self,
        run_id: &str,
        stage: &str,
        body: Body,
        wait: Duration,
    ) -> Result<(), Refusal> {
        let mut guard = self.lock();
        let slot = guard
            .as_mut()
            .filter(|slot| {
                slot.run_id == run_id
                    && slot.stage == stage
                    && slot.pending.is_none()
                    && !slot.answered
            })
            .ok_or(Refusal::NotWaiting)?;
        // A run that was asked to stop is not asked for an answer: the stop came first.
        if slot.stopped() {
            return Err(Refusal::NotWaiting);
        }
        let answer = match (slot.gate.kind, body) {
            (GateKind::Review, Body::Review { decision, note }) => {
                let approve = match decision.as_str() {
                    "approve" => true,
                    "reject" => false,
                    _ => return Err(Refusal::Answer),
                };
                GateAnswer::Review { approve, note }
            }
            (GateKind::Input, Body::Input { answers }) => GateAnswer::Input { answers },
            _ => return Err(Refusal::Shape),
        };
        let ask = GateAsk {
            stage: &slot.stage,
            gate: &slot.gate,
            outcome: slot.outcome.as_deref(),
            outputs: &slot.outputs,
            iteration: slot.iteration,
        };
        if !answer_is_good(&ask, &answer) {
            return Err(Refusal::Answer);
        }
        let id = slot.id;
        let taken = Arc::new(AtomicBool::new(false));
        slot.pending = Some(Offered {
            answer,
            taken: Arc::clone(&taken),
        });
        self.inner.changed.notify_all();
        let until = Instant::now() + wait;
        loop {
            // Looked at first: a gate that has opened again for the next pass is another slot, and this answer was taken.
            if taken.load(Ordering::SeqCst) {
                return Ok(());
            }
            // The slot is this one, and the answer is still left. Anything else means it was withdrawn or the gate ended.
            let mine = guard
                .as_ref()
                .is_some_and(|slot| slot.id == id && slot.pending.is_some());
            if !mine {
                return Err(Refusal::NotWaiting);
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                if let Some(slot) = guard.as_mut().filter(|slot| slot.id == id) {
                    slot.pending = None;
                }
                return Err(Refusal::NotWaiting);
            }
            guard = self
                .inner
                .changed
                .wait_timeout(guard, left)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
    }
}

/// The source of answers of one run that the canvas started: a script that answers what it does not defer, and the
/// route for the rest.
pub struct CanvasAnswers {
    shared: GateBox,
    run_id: String,
    script: Option<ScriptAnswers>,
    /// Set by a signal that ends the server. A gate that waits then ends its wait, as a session ends with the signal.
    interrupt: Option<Arc<AtomicBool>>,
    /// The marker that asks this run to stop.
    stop: Option<StopMarker>,
}

impl CanvasAnswers {
    /// The flag that a signal sets.
    pub fn with_interrupt(mut self, flag: Arc<AtomicBool>) -> CanvasAnswers {
        self.interrupt = Some(flag);
        self
    }

    /// The marker of the run's stop request, so that a stop wins over an answer that has not been taken.
    pub fn with_stop(mut self, marker: StopMarker) -> CanvasAnswers {
        self.stop = Some(marker);
        self
    }

    /// Closes the slot of this run, if it is the one that is open, and wakes a route that waits on it. A route knows by
    /// its own flag whether its answer was taken, so the slot can go.
    fn close(&self) {
        let mut guard = self.shared.lock();
        if guard
            .as_ref()
            .is_some_and(|slot| slot.run_id == self.run_id)
        {
            *guard = None;
        }
        self.shared.inner.changed.notify_all();
    }
}

impl Drop for CanvasAnswers {
    fn drop(&mut self) {
        self.close();
    }
}

impl GateAnswers for CanvasAnswers {
    fn open(&mut self, ask: &GateAsk<'_>) -> GateOpen {
        if let Some(script) = self.script.as_mut() {
            if !script.defers(ask.stage, ask.iteration) {
                return script.open(ask);
            }
        }
        let mut guard = self.shared.lock();
        *guard = Some(Slot {
            id: self.shared.inner.opened.fetch_add(1, Ordering::SeqCst),
            run_id: self.run_id.clone(),
            stage: ask.stage.to_string(),
            iteration: ask.iteration,
            gate: ask.gate.clone(),
            outcome: ask.outcome.map(str::to_string),
            outputs: ask.outputs.to_vec(),
            pending: None,
            answered: false,
            stop: self.stop.clone(),
        });
        self.shared.inner.changed.notify_all();
        GateOpen::Wait
    }

    fn poll(&mut self, ask: &GateAsk<'_>) -> GatePoll {
        if self
            .interrupt
            .as_ref()
            .is_some_and(|flag| flag.load(Ordering::SeqCst))
        {
            return GatePoll::Interrupted;
        }
        let mut guard = self.shared.lock();
        let until = Instant::now() + Duration::from_millis(GATE_LOOK_MS);
        loop {
            let Some(slot) = guard
                .as_mut()
                .filter(|slot| slot.run_id == self.run_id && slot.stage == ask.stage)
            else {
                return GatePoll::Closed;
            };
            if slot.pending.is_some() {
                // A stop that came first wins: the answer is withdrawn, and the route answers that the stage stopped
                // waiting.
                if slot.stopped() {
                    slot.pending = None;
                    self.shared.inner.changed.notify_all();
                    return GatePoll::Pending;
                }
                if let Some(offered) = slot.pending.take() {
                    slot.answered = true;
                    offered.taken.store(true, Ordering::SeqCst);
                    self.shared.inner.changed.notify_all();
                    return GatePoll::Answer(offered.answer);
                }
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return GatePoll::Pending;
            }
            guard = self
                .shared
                .inner
                .changed
                .wait_timeout(guard, left)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
    }

    // `poll` waits for the whole look.
    fn pause_ms(&self) -> u64 {
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHORT: Duration = Duration::from_millis(60);

    fn review(note: Option<&str>) -> Body {
        Body::Review {
            decision: "approve".to_string(),
            note: note.map(str::to_string),
        }
    }

    fn gate() -> (Gate, Vec<(String, String)>) {
        (
            Gate {
                kind: GateKind::Review,
                instruction: "Look.".to_string(),
            },
            vec![("note".to_string(), "NOTE.md".to_string())],
        )
    }

    /// Opens a review gate with a note path, as the runner does when the gate starts. `pass` is the iteration.
    fn open_pass(answers: &mut CanvasAnswers, pass: u32) {
        let (gate, outputs) = gate();
        let ask = GateAsk {
            stage: "approve",
            gate: &gate,
            outcome: None,
            outputs: &outputs,
            iteration: pass,
        };
        assert_eq!(answers.open(&ask), GateOpen::Wait);
    }

    fn opened(boxed: &GateBox, run_id: &str) -> CanvasAnswers {
        let mut answers = boxed.for_run(run_id, None);
        open_pass(&mut answers, 1);
        answers
    }

    fn look(answers: &mut CanvasAnswers) -> GatePoll {
        let (gate, outputs) = gate();
        let ask = GateAsk {
            stage: "approve",
            gate: &gate,
            outcome: None,
            outputs: &outputs,
            iteration: 1,
        };
        answers.poll(&ask)
    }

    /// A folder of its own, so the stop marker of a test is not another test's.
    fn scratch(label: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "answers-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn an_answer_is_applied_when_the_runner_takes_it() {
        let boxed = GateBox::new();
        let mut answers = opened(&boxed, "r1");
        let looking = std::thread::spawn(move || loop {
            if let GatePoll::Answer(answer) = look(&mut answers) {
                return answer;
            }
        });
        let offered = boxed.offer("r1", "approve", review(Some("ok")), Duration::from_secs(5));
        assert_eq!(offered, Ok(()));
        assert_eq!(
            looking.join().unwrap(),
            GateAnswer::Review {
                approve: true,
                note: Some("ok".to_string())
            }
        );
    }

    #[test]
    fn an_answer_that_nobody_takes_is_withdrawn_and_applied_by_no_one() {
        let boxed = GateBox::new();
        let mut answers = opened(&boxed, "r1");
        assert_eq!(
            boxed.offer("r1", "approve", review(None), SHORT),
            Err(Refusal::NotWaiting)
        );
        // The runner looks afterwards and finds nothing: the answer is gone, not waiting for it.
        assert_eq!(look(&mut answers), GatePoll::Pending);
    }

    #[test]
    fn the_end_of_the_runner_before_it_takes_the_answer_refuses_it() {
        let boxed = GateBox::new();
        let answers = opened(&boxed, "r1");
        let ending = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(30));
            drop(answers);
        });
        let started = Instant::now();
        assert_eq!(
            boxed.offer("r1", "approve", review(None), Duration::from_secs(5)),
            Err(Refusal::NotWaiting)
        );
        // It did not wait out its time: the end of the runner woke it.
        assert!(started.elapsed() < Duration::from_secs(4));
        ending.join().unwrap();
    }

    #[test]
    fn an_answer_that_was_taken_is_applied_though_the_gate_has_opened_again_for_the_next_pass() {
        let boxed = GateBox::new();
        let mut answers = opened(&boxed, "r1");
        let route = {
            let boxed = boxed.clone();
            std::thread::spawn(move || {
                boxed.offer("r1", "approve", review(None), Duration::from_secs(5))
            })
        };
        // The runner takes the answer, and the loop asks the same stage again before the route has looked.
        let taken = loop {
            if let GatePoll::Answer(answer) = look(&mut answers) {
                break answer;
            }
        };
        open_pass(&mut answers, 2);
        assert!(matches!(taken, GateAnswer::Review { approve: true, .. }));
        assert_eq!(route.join().unwrap(), Ok(()));
        // The new pass waits for an answer of its own.
        assert_eq!(look(&mut answers), GatePoll::Pending);
        assert_eq!(
            boxed.offer("r1", "approve", review(None), SHORT),
            Err(Refusal::NotWaiting)
        );
    }

    #[test]
    fn the_first_good_answer_wins_and_a_later_one_is_late() {
        let boxed = GateBox::new();
        let mut answers = opened(&boxed, "r1");
        let first = {
            let boxed = boxed.clone();
            std::thread::spawn(move || {
                boxed.offer("r1", "approve", review(None), Duration::from_secs(5))
            })
        };
        let taken = loop {
            if let GatePoll::Answer(answer) = look(&mut answers) {
                break answer;
            }
        };
        assert_eq!(first.join().unwrap(), Ok(()));
        assert!(matches!(taken, GateAnswer::Review { approve: true, .. }));
        assert_eq!(
            boxed.offer("r1", "approve", review(None), SHORT),
            Err(Refusal::NotWaiting)
        );
    }

    #[test]
    fn a_gate_of_another_run_or_stage_is_not_the_one_that_waits() {
        let boxed = GateBox::new();
        let _answers = opened(&boxed, "r1");
        for (run, stage) in [("r2", "approve"), ("r1", "other")] {
            assert_eq!(
                boxed.offer(run, stage, review(None), SHORT),
                Err(Refusal::NotWaiting)
            );
        }
    }

    #[test]
    fn a_refused_answer_is_not_left_for_the_runner() {
        let boxed = GateBox::new();
        let mut answers = opened(&boxed, "r1");
        let wrong_decision = Body::Review {
            decision: "maybe".to_string(),
            note: None,
        };
        assert_eq!(
            boxed.offer("r1", "approve", wrong_decision, SHORT),
            Err(Refusal::Answer)
        );
        let other_kind = Body::Input {
            answers: BTreeMap::new(),
        };
        assert_eq!(
            boxed.offer("r1", "approve", other_kind, SHORT),
            Err(Refusal::Shape)
        );
        assert_eq!(look(&mut answers), GatePoll::Pending);
    }

    #[test]
    fn a_stop_that_came_first_refuses_the_answer_and_leaves_nothing_for_the_runner() {
        let dir = scratch("first");
        let boxed = GateBox::new();
        let mut answers = boxed
            .for_run("r1", None)
            .with_stop(StopMarker::in_run_dir(&dir));
        open_pass(&mut answers, 1);
        std::fs::write(dir.join("stop"), "").unwrap();
        let started = Instant::now();
        assert_eq!(
            boxed.offer("r1", "approve", review(None), Duration::from_secs(5)),
            Err(Refusal::NotWaiting)
        );
        assert!(started.elapsed() < Duration::from_secs(4));
        assert_eq!(look(&mut answers), GatePoll::Pending);
    }

    #[test]
    fn a_stop_that_lands_while_an_answer_is_in_flight_wins_over_it() {
        let dir = scratch("flight");
        let boxed = GateBox::new();
        let mut answers = boxed
            .for_run("r1", None)
            .with_stop(StopMarker::in_run_dir(&dir));
        open_pass(&mut answers, 1);
        let route = {
            let boxed = boxed.clone();
            std::thread::spawn(move || {
                boxed.offer("r1", "approve", review(None), Duration::from_secs(5))
            })
        };
        // The answer is left, and the stop lands before the runner looks.
        while boxed
            .lock()
            .as_ref()
            .is_some_and(|slot| slot.pending.is_none())
        {
            std::thread::yield_now();
        }
        std::fs::write(dir.join("stop"), "").unwrap();
        let started = Instant::now();
        assert_eq!(look(&mut answers), GatePoll::Pending);
        assert_eq!(route.join().unwrap(), Err(Refusal::NotWaiting));
        assert!(started.elapsed() < Duration::from_secs(4));
    }

    #[test]
    fn a_signal_ends_the_wait() {
        let boxed = GateBox::new();
        let flag = Arc::new(AtomicBool::new(false));
        let mut answers = opened(&boxed, "r1").with_interrupt(Arc::clone(&flag));
        flag.store(true, Ordering::SeqCst);
        assert_eq!(look(&mut answers), GatePoll::Interrupted);
    }
}
