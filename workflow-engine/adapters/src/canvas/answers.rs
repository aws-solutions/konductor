// SPDX-License-Identifier: Apache-2.0
//! The answers that the canvas route gives to the gates of the run this server started.
//!
//! The route and the runner of the run meet in one place, the [`GateBox`]. A gate that waits for a person opens a slot in
//! it. The route checks an answer against that slot and leaves it there, and the runner takes it at its next look. Both
//! sides work under one lock, so an answer is applied or refused, never both: the route either sees its answer taken, or
//! withdraws it. A text that a person typed passes through here to the runner and nowhere else. It is held in memory
//! until it is taken, and no path, message or log line of this module holds it.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use workflow_core::limits::GATE_LOOK_MS;
use workflow_core::model::{Gate, GateKind};
use workflow_core::ports::{GateAnswer, GateAnswers, GateAsk, GateOpen, GatePoll};
use workflow_core::runner::answer_is_good;

use crate::fake_harness::ScriptAnswers;

/// How long the route waits for the runner to take an answer it has left. The runner looks every
/// [`GATE_LOOK_MS`] milliseconds, so a runner that is alive takes it at once. One that has stopped looking, as when a
/// stop came first, never does, and the route withdraws the answer after this time.
pub(super) const TAKE_WAIT: Duration = Duration::from_secs(5);

/// The gate that waits, with what the route needs to check an answer against it.
struct Slot {
    run_id: String,
    stage: String,
    iteration: u32,
    gate: Gate,
    outcome: Option<String>,
    outputs: Vec<(String, String)>,
    /// An answer that the route has left and the runner has not taken.
    pending: Option<GateAnswer>,
    /// Whether the runner has taken an answer. A gate takes one: the first good answer wins.
    answered: bool,
}

struct Inner {
    slot: Mutex<Option<Slot>>,
    changed: Condvar,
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
        }
    }

    fn lock(&self) -> MutexGuard<'_, Option<Slot>> {
        self.inner
            .slot
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// Checks `body` against the gate that waits, leaves the answer for the runner, and waits until the runner has taken
    /// it. A stop or the end of the run before that withdraws it, and the answer is [`Refusal::NotWaiting`].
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
        slot.pending = Some(answer);
        self.inner.changed.notify_all();
        let until = Instant::now() + wait;
        loop {
            match guard.as_mut() {
                // The runner has taken it.
                Some(slot) if slot.run_id == run_id && slot.stage == stage && slot.answered => {
                    return Ok(())
                }
                Some(slot) if slot.run_id == run_id && slot.stage == stage => {}
                // The gate ended, or another one opened, and nobody took the answer.
                _ => return Err(Refusal::NotWaiting),
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                if let Some(slot) = guard.as_mut() {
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
}

impl CanvasAnswers {
    /// The flag that a signal sets.
    pub fn with_interrupt(mut self, flag: Arc<AtomicBool>) -> CanvasAnswers {
        self.interrupt = Some(flag);
        self
    }

    /// Closes the slot of this run, if it is the one that is open, and wakes a route that waits on it. A slot whose
    /// answer was taken stays as it is, so a route that wakes after the runner has gone on still sees its answer taken.
    fn close(&self) {
        let mut guard = self.shared.lock();
        if guard
            .as_ref()
            .is_some_and(|slot| slot.run_id == self.run_id && !slot.answered)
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
            run_id: self.run_id.clone(),
            stage: ask.stage.to_string(),
            iteration: ask.iteration,
            gate: ask.gate.clone(),
            outcome: ask.outcome.map(str::to_string),
            outputs: ask.outputs.to_vec(),
            pending: None,
            answered: false,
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
            if let Some(answer) = slot.pending.take() {
                slot.answered = true;
                self.shared.inner.changed.notify_all();
                return GatePoll::Answer(answer);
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

    /// Opens a review gate with a note path, as the runner does when the gate starts.
    fn opened(boxed: &GateBox, run_id: &str) -> CanvasAnswers {
        let mut answers = boxed.for_run(run_id, None);
        let gate = Gate {
            kind: GateKind::Review,
            instruction: "Look.".to_string(),
        };
        let outputs = vec![("note".to_string(), "NOTE.md".to_string())];
        let ask = GateAsk {
            stage: "approve",
            gate: &gate,
            outcome: None,
            outputs: &outputs,
            iteration: 1,
        };
        assert_eq!(answers.open(&ask), GateOpen::Wait);
        answers
    }

    fn ask() -> (Gate, Vec<(String, String)>) {
        (
            Gate {
                kind: GateKind::Review,
                instruction: "Look.".to_string(),
            },
            vec![("note".to_string(), "NOTE.md".to_string())],
        )
    }

    #[test]
    fn an_answer_is_applied_when_the_runner_takes_it() {
        let boxed = GateBox::new();
        let mut answers = opened(&boxed, "r1");
        let (gate, outputs) = ask();
        let looking = std::thread::spawn(move || {
            let ask = GateAsk {
                stage: "approve",
                gate: &gate,
                outcome: None,
                outputs: &outputs,
                iteration: 1,
            };
            loop {
                if let GatePoll::Answer(answer) = answers.poll(&ask) {
                    return answer;
                }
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
        let (gate, outputs) = ask();
        let ask = GateAsk {
            stage: "approve",
            gate: &gate,
            outcome: None,
            outputs: &outputs,
            iteration: 1,
        };
        assert_eq!(answers.poll(&ask), GatePoll::Pending);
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
    fn the_first_good_answer_wins_and_a_later_one_is_late() {
        let boxed = GateBox::new();
        let mut answers = opened(&boxed, "r1");
        let (gate, outputs) = ask();
        let ask = GateAsk {
            stage: "approve",
            gate: &gate,
            outcome: None,
            outputs: &outputs,
            iteration: 1,
        };
        let first = {
            let boxed = boxed.clone();
            std::thread::spawn(move || {
                boxed.offer("r1", "approve", review(None), Duration::from_secs(5))
            })
        };
        let taken = loop {
            if let GatePoll::Answer(answer) = answers.poll(&ask) {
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
        let (gate, outputs) = ask();
        let ask = GateAsk {
            stage: "approve",
            gate: &gate,
            outcome: None,
            outputs: &outputs,
            iteration: 1,
        };
        assert_eq!(answers.poll(&ask), GatePoll::Pending);
    }

    #[test]
    fn a_signal_ends_the_wait() {
        let boxed = GateBox::new();
        let flag = Arc::new(AtomicBool::new(false));
        let mut answers = opened(&boxed, "r1").with_interrupt(Arc::clone(&flag));
        let (gate, outputs) = ask();
        let ask = GateAsk {
            stage: "approve",
            gate: &gate,
            outcome: None,
            outputs: &outputs,
            iteration: 1,
        };
        flag.store(true, Ordering::SeqCst);
        assert_eq!(answers.poll(&ask), GatePoll::Interrupted);
    }
}
