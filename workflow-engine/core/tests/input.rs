// SPDX-License-Identifier: Apache-2.0
//! Typed input across threads: a message sent while a turn ends is either in the next turn or refused, never lost.

use std::sync::{Arc, Mutex};

use workflow_core::input::{InputRefusal, LinePipe, StageInputs, TurnEnd, UserLines};

#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<String>>>);

impl LinePipe for Captured {
    fn write_line(&mut self, line: &str) {
        self.0.lock().unwrap().push(line.to_string());
    }
}

#[test]
fn a_message_racing_the_end_of_a_turn_joins_the_next_turn_or_gets_stage_ending() {
    let (mut delivered_count, mut refused_count) = (0, 0);
    for _ in 0..500 {
        let inputs = StageInputs::new();
        let open = inputs.open("plan", true);
        let pipe = Captured::default();
        open.attach(UserLines::new(Box::new(pipe.clone())), "prompt");
        let sender = {
            let inputs = inputs.clone();
            std::thread::spawn(move || inputs.send("plan", "raced"))
        };
        let first = open.turns().turn_ended();
        let answer = sender.join().unwrap();
        let second = open.turns().turn_ended();
        let raced = vec!["raced".to_string()];
        let delivered = first == TurnEnd::Next(raced.clone()) || second == TurnEnd::Next(raced);
        let lines = pipe.0.lock().unwrap().len();
        match answer {
            Ok(0) => {
                assert!(delivered, "{first:?} {second:?}");
                assert_eq!(lines, 2);
                delivered_count += 1;
            }
            Err(InputRefusal::StageEnding) => {
                assert!(!delivered, "{first:?} {second:?}");
                assert_eq!(lines, 1);
                refused_count += 1;
            }
            other => panic!("{other:?}"),
        }
        assert!(open.close().is_empty());
    }
    assert_eq!(delivered_count + refused_count, 500);
}
