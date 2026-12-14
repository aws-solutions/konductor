// SPDX-License-Identifier: Apache-2.0
//! Typed input across threads: a message sent while turns end is either in a turn, given back by `close`, or refused,
//! never lost.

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
    let (mut accepted_total, mut refused_total) = (0, 0);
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
        accepted_total += accepted.len();
        refused_total += SENDS - accepted.len();
    }
    assert_eq!(accepted_total + refused_total, 300 * SENDS);
}
