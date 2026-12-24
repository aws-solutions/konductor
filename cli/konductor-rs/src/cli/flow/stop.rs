// SPDX-License-Identifier: Apache-2.0
//
// stop.rs: `konductor flow stop <run-id>`.
//
// It asks a run to stop by making the empty file `stop` in the run folder, and it signals nothing: the owner of the
// run looks for the file, ends its own session and halts the run. It makes the file only when the run says `running`
// and the workspace lock is held by that run's owner, so a request is never saved for a run that nobody will read it
// for. Unlike the canvas, it does not end a run whose owner is gone: the next `flow run` or `flow view` does.

use workflow_adapters::stop::{holder, Holder};
use workflow_core::time::is_run_id;

use super::*;

/// The sentence for a run that is not running, by its status.
fn ended(run_id: &str, status: RunStatus) -> String {
    format!(
        "Run {run_id} is not running. Its status is {}.",
        status.as_str()
    )
}

/// Why a request is not made, in a sentence, or `Ok` when it can be. The state of the run and the holder of the lock
/// decide, in that order. When the lock says the owner is gone, `reread` gives the status of the run once more: a run
/// can end between the first read and the look at the lock, and then its status is the answer, not its owner.
fn decide(
    run_id: &str,
    status: RunStatus,
    holder: Holder,
    reread: impl FnOnce() -> RunStatus,
) -> Result<(), String> {
    if !status.is_live() {
        return Err(ended(run_id, status));
    }
    let owner_gone = match holder {
        Holder::ThisRun | Holder::Unknown => return Ok(()),
        Holder::Free => format!(
            "Run {run_id} is not running: its owner is gone. The next `flow run` or `flow view` ends it."
        ),
        Holder::Other => format!(
            "Run {run_id} is not running: its owner is gone, and another run or check holds the workspace."
        ),
    };
    match reread() {
        again if again.is_live() => Err(owner_gone),
        now => Err(ended(run_id, now)),
    }
}

/// Runs `flow stop`. A run id that is not one, or a run that is not there, is a usage error. A run that is not
/// running is exit 1 and writes nothing.
pub(super) fn stop(
    context: &Context,
    run_id: &str,
    out: &mut dyn Write,
    err: &mut dyn Write,
) -> u8 {
    if !is_run_id(run_id) {
        let message = "A run id looks like `20261105-1200-a7b3c`.";
        return usage_error(message, context, out, err);
    }
    let run = match verify::read_run(context, run_id) {
        Ok(run) => run,
        Err(message) => return usage_error(&message, context, out, err),
    };
    // A run that is not running has no lock to look at. The lock of a run that is, is looked at without being taken.
    // `peek` does take the claim file for a moment, so a `flow stop` that races a start in another process can make
    // that start fail on the lock. The canvas route avoids it with its `starts` mutex, which a CLI process cannot
    // share; `flow view` peeks the same way.
    let held = if run.status.is_live() {
        match holder(context.project_root, run_id) {
            Ok(held) => held,
            Err(_) => {
                let message = "Could not look at who holds the workspace lock.";
                return runtime_error(message, context, out, err);
            }
        }
    } else {
        Holder::Free
    };
    // A second read that fails leaves the first answer standing: the run still reads as running.
    let reread =
        || verify::read_run(context, run_id).map_or(RunStatus::Running, |again| again.status);
    if let Err(sentence) = decide(run_id, run.status, held, reread) {
        return runtime_error(&sentence, context, out, err);
    }
    // The error of the request names its path from the project root, so it is passed on as it is.
    if let Err(cause) = StopMarker::request(context.project_root, run_id) {
        return runtime_error(&cause.0, context, out, err);
    }
    if context.json {
        let mut object = Json::object();
        object.insert("run_id", Json::str(run_id));
        object.insert("stop", Json::str("requested"));
        let _ = writeln!(out, "{}", object.compact());
    } else {
        let _ = writeln!(out, "Saved a stop request for run {run_id}.");
        let _ = writeln!(
            out,
            "The run's owner ends the session when it sees the request, which can take about 12 seconds."
        );
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    const RUN_ID: &str = "20261105-1200-abcde";

    #[test]
    fn flow_stop_names_a_lock_held_by_another_run_or_a_verify() {
        let running = |held| decide(RUN_ID, RunStatus::Running, held, || RunStatus::Running);
        assert_eq!(running(Holder::ThisRun), Ok(()));
        assert_eq!(running(Holder::Unknown), Ok(()));
        assert_eq!(
            running(Holder::Free),
            Err(format!(
                "Run {RUN_ID} is not running: its owner is gone. The next `flow run` or `flow view` ends it."
            ))
        );
        assert_eq!(
            running(Holder::Other),
            Err(format!(
                "Run {RUN_ID} is not running: its owner is gone, and another run or check holds the workspace."
            ))
        );
    }

    #[test]
    fn a_waiting_run_is_stopped_like_a_running_one() {
        let waiting = |held| decide(RUN_ID, RunStatus::Waiting, held, || RunStatus::Waiting);
        assert_eq!(waiting(Holder::ThisRun), Ok(()));
        assert_eq!(waiting(Holder::Unknown), Ok(()));
        assert_eq!(
            waiting(Holder::Free),
            Err(format!(
                "Run {RUN_ID} is not running: its owner is gone. The next `flow run` or `flow view` ends it."
            ))
        );
        // A run that stopped waiting and ended between the two reads is named by its status.
        assert_eq!(
            decide(RUN_ID, RunStatus::Waiting, Holder::Free, || {
                RunStatus::Halted
            }),
            Err(format!(
                "Run {RUN_ID} is not running. Its status is halted."
            ))
        );
    }

    #[test]
    fn a_run_that_ended_is_named_by_its_status_whoever_holds_the_lock() {
        for (status, word) in [(RunStatus::Passed, "passed"), (RunStatus::Halted, "halted")] {
            for held in [
                Holder::ThisRun,
                Holder::Unknown,
                Holder::Free,
                Holder::Other,
            ] {
                assert_eq!(
                    decide(RUN_ID, status, held, || RunStatus::Running),
                    Err(format!(
                        "Run {RUN_ID} is not running. Its status is {word}."
                    )),
                    "{word} with {held:?}"
                );
            }
        }
    }

    // A run can end between the first read of its state and the look at the lock. That cannot be made to happen
    // without a timing dependence in a binary test, so the second read is a parameter of `decide` and this test gives
    // it the answer of a run that ended in between.
    #[test]
    fn a_run_that_ended_after_the_first_read_is_named_by_its_status() {
        for held in [Holder::Free, Holder::Other] {
            for (status, word) in [(RunStatus::Passed, "passed"), (RunStatus::Halted, "halted")] {
                assert_eq!(
                    decide(RUN_ID, RunStatus::Running, held, || status),
                    Err(format!(
                        "Run {RUN_ID} is not running. Its status is {word}."
                    )),
                    "{word} with {held:?}"
                );
            }
        }
        // A holder that is alive never looks at the state again, so it cannot turn a request into a refusal.
        for held in [Holder::ThisRun, Holder::Unknown] {
            assert_eq!(
                decide(RUN_ID, RunStatus::Running, held, || unreachable!(
                    "no second read"
                )),
                Ok(())
            );
        }
    }
}
