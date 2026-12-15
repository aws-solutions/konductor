// SPDX-License-Identifier: Apache-2.0
//! Typed input across threads: a message sent while turns end is either in a turn, given back by `close`, or refused,
//! never lost, and a turn being written does not hold up a send.

use std::sync::{Arc, Barrier, Mutex};

use workflow_core::input::{InputRefusal, LinePipe, PipeClosed, StageInputs, TurnEnd, UserLines};

#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<String>>>);

impl LinePipe for Captured {
    fn write_line(&mut self, line: &str) -> Result<(), PipeClosed> {
        self.0.lock().unwrap().push(line.to_string());
        Ok(())
    }
}

#[test]
fn messages_racing_turn_ends_are_each_in_a_turn_given_back_or_refused() {
    const SENDS: usize = 30;
    let mut raced = 0;
    for _ in 0..300 {
        let inputs = StageInputs::new();
        let open = inputs.open("plan", true);
        let pipe = Captured::default();
        open.attach(UserLines::new(Box::new(pipe.clone())), "prompt");
        let start = Arc::new(Barrier::new(2));
        let sender = {
            let (inputs, start) = (inputs.clone(), Arc::clone(&start));
            std::thread::spawn(move || {
                start.wait();
                let mut accepted = Vec::new();
                for n in 0..SENDS {
                    let text = format!("m{n}");
                    match inputs.send("plan", &text) {
                        Ok(_) => accepted.push(text),
                        Err(InputRefusal::StageEnding | InputRefusal::InputLimit) => {}
                        Err(other) => panic!("{other:?}"),
                    }
                }
                accepted
            })
        };
        let turns = open.turns();
        start.wait();
        let mut sent: Vec<String> = Vec::new();
        let mut next_turns = 0;
        while let TurnEnd::Next(messages) = turns.turn_ended() {
            next_turns += 1;
            sent.extend(messages);
        }
        let accepted = sender.join().unwrap();
        let unsent = open.close();
        let mut returned = sent.clone();
        returned.extend(unsent);
        assert_eq!(
            accepted, returned,
            "every accepted message is sent or given back, in order"
        );
        assert_eq!(pipe.0.lock().unwrap().len(), 1 + next_turns);
        if next_turns > 0 {
            raced += 1;
        }
    }
    assert!(raced > 0, "no round sent a typed turn, so nothing raced");
}

/// A pipe that tells `entered` when a write starts, then waits for `release` to say whether the line arrived.
struct Slow {
    entered: std::sync::mpsc::Sender<()>,
    release: std::sync::mpsc::Receiver<bool>,
    lines: Captured,
}

impl LinePipe for Slow {
    fn write_line(&mut self, line: &str) -> Result<(), PipeClosed> {
        if self.lines.0.lock().unwrap().is_empty() {
            return self.lines.write_line(line);
        }
        self.entered.send(()).unwrap();
        if self.release.recv().unwrap() {
            self.lines.write_line(line)
        } else {
            Err(PipeClosed)
        }
    }
}

/// Ends a turn of `open` on its own thread while its session is slow to read, sends `during` meanwhile, then lets
/// the write end as `arrives` says. Gives the send's answer, the turn end and what closing gave back.
fn slow_turn(arrives: bool, during: &str) -> (Result<usize, InputRefusal>, TurnEnd, Vec<String>) {
    let inputs = StageInputs::new();
    let open = inputs.open("plan", true);
    let (entered, started) = std::sync::mpsc::channel();
    let (release, released) = std::sync::mpsc::channel();
    open.attach(
        UserLines::new(Box::new(Slow {
            entered,
            release: released,
            lines: Captured::default(),
        })),
        "the prompt",
    );
    inputs.send("plan", "one").unwrap();
    let turns = open.turns();
    let ender = std::thread::spawn(move || turns.turn_ended());
    started
        .recv_timeout(std::time::Duration::from_secs(10))
        .expect("the turn's write began");
    let (answer, answered) = std::sync::mpsc::channel();
    let sender = inputs.clone();
    let during = during.to_string();
    std::thread::spawn(move || answer.send(sender.send("plan", &during)).unwrap());
    let sent = answered
        .recv_timeout(std::time::Duration::from_secs(10))
        .expect("a send does not wait for a turn being written");
    release.send(arrives).unwrap();
    let end = ender.join().unwrap();
    (sent, end, open.close())
}

#[test]
fn a_message_sent_while_a_turn_is_written_waits_for_the_next_turn() {
    let (sent, end, unsent) = slow_turn(true, "two");
    assert_eq!(sent, Ok(0));
    assert_eq!(end, TurnEnd::Next(vec!["one".to_string()]));
    assert_eq!(unsent, ["two".to_string()]);
}

#[test]
fn a_turn_the_session_does_not_take_goes_back_as_unsent_with_what_came_meanwhile() {
    let (sent, end, unsent) = slow_turn(false, "two");
    assert_eq!(sent, Ok(0));
    assert_eq!(end, TurnEnd::Ending);
    assert_eq!(unsent, ["one".to_string(), "two".to_string()]);
}

#[test]
fn a_stage_closed_during_a_write_gives_the_turn_back_and_its_next_stage_keeps_its_input() {
    let inputs = StageInputs::new();
    let open = inputs.open("plan", true);
    let (entered, started) = std::sync::mpsc::channel();
    let (release, released) = std::sync::mpsc::channel();
    let old_lines = Captured::default();
    open.attach(
        UserLines::new(Box::new(Slow {
            entered,
            release: released,
            lines: old_lines.clone(),
        })),
        "the prompt",
    );
    inputs.send("plan", "one").unwrap();
    let turns = open.turns();
    let ender = std::thread::spawn(move || turns.turn_ended());
    started
        .recv_timeout(std::time::Duration::from_secs(10))
        .expect("the turn's write began");
    assert_eq!(open.close(), ["one".to_string()]);
    let next = inputs.open("check", true);
    let new_lines = Captured::default();
    next.attach(
        UserLines::new(Box::new(new_lines.clone())),
        "the next prompt",
    );
    release.send(true).unwrap();
    assert_eq!(ender.join().unwrap(), TurnEnd::Ending);
    inputs.send("check", "two").unwrap();
    assert!(matches!(next.turns().turn_ended(), TurnEnd::Next(m) if m == ["two".to_string()]));
    assert_eq!(
        new_lines.0.lock().unwrap().len(),
        2,
        "the new stage's turn went to its own input"
    );
}

/// A stage whose `Slow` input is attached, with the channels that see its next write begin and let it end.
fn slow_stage(
    inputs: &StageInputs,
    stage: &str,
) -> (
    workflow_core::input::OpenStage,
    std::sync::mpsc::Receiver<()>,
    std::sync::mpsc::Sender<bool>,
) {
    let open = inputs.open(stage, true);
    let (entered, started) = std::sync::mpsc::channel();
    let (release, released) = std::sync::mpsc::channel();
    open.attach(
        UserLines::new(Box::new(Slow {
            entered,
            release: released,
            lines: Captured::default(),
        })),
        "the prompt",
    );
    (open, started, release)
}

#[test]
fn a_late_turn_end_of_a_closed_stage_leaves_the_next_stage_turn_being_written() {
    let wait = std::time::Duration::from_secs(10);
    let inputs = StageInputs::new();
    let (old, old_started, old_release) = slow_stage(&inputs, "plan");
    inputs.send("plan", "one").unwrap();
    let old_turns = old.turns();
    let old_ender = std::thread::spawn(move || old_turns.turn_ended());
    old_started
        .recv_timeout(wait)
        .expect("the old turn's write began");
    assert_eq!(old.close(), ["one".to_string()]);
    let (next, next_started, next_release) = slow_stage(&inputs, "check");
    inputs.send("check", "two").unwrap();
    let next_turns = next.turns();
    let next_ender = std::thread::spawn(move || next_turns.turn_ended());
    next_started
        .recv_timeout(wait)
        .expect("the new turn's write began");
    old_release.send(true).unwrap();
    assert_eq!(old_ender.join().unwrap(), TurnEnd::Ending);
    next_release.send(true).unwrap();
    assert_eq!(
        next_ender.join().unwrap(),
        TurnEnd::Next(vec!["two".to_string()])
    );
    assert_eq!(next.close(), Vec::<String>::new());
}

#[test]
fn a_stage_closed_during_a_write_gives_the_turn_back_before_a_message_sent_meanwhile() {
    let inputs = StageInputs::new();
    let (open, started, release) = slow_stage(&inputs, "plan");
    inputs.send("plan", "one").unwrap();
    let turns = open.turns();
    let ender = std::thread::spawn(move || turns.turn_ended());
    started
        .recv_timeout(std::time::Duration::from_secs(10))
        .expect("the turn's write began");
    inputs.send("plan", "two").unwrap();
    assert_eq!(open.close(), ["one".to_string(), "two".to_string()]);
    release.send(true).unwrap();
    assert_eq!(ender.join().unwrap(), TurnEnd::Ending);
}
