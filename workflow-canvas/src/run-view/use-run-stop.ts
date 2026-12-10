// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState } from 'react';
import { messageOf } from '../api/message-of';
import { isStopping, type RunStopState, type StopRun } from './run-stop';

const IDLE: RunStopState = { kind: 'idle' };

const NO_ANSWER = 'The server did not answer the request to stop the run.';

// The run an ask is of, so the state of one run is never shown for another.
interface Held {
  readonly runId: string;
  readonly state: RunStopState;
}

/** The ask to stop the run being followed, and the way to make it. */
export interface RunStop {
  readonly state: RunStopState;
  /** Asks the run to stop. It does nothing while an ask is in flight or saved. */
  ask(): void;
}

/**
 * Asks the run `runId` to stop through `stop`. The ask in flight is aborted
 * when the run changes and on unmount, and no state is set after that. A
 * change of run drops the state too, so any run, the one left included,
 * starts at `idle`.
 */
export function useRunStop({
  stop,
  runId,
}: {
  /** `undefined` for a server that does not serve the call. */
  readonly stop: StopRun | undefined;
  readonly runId: string | undefined;
}): RunStop {
  const [held, setHeld] = useState<Held>();
  const inFlight = useRef<AbortController>(undefined);
  useEffect(
    () => () => {
      inFlight.current?.abort();
      inFlight.current = undefined;
      setHeld(undefined);
    },
    [runId],
  );
  const state = held !== undefined && held.runId === runId ? held.state : IDLE;
  const ask = () => {
    if (
      stop === undefined ||
      runId === undefined ||
      inFlight.current !== undefined ||
      isStopping(state)
    ) {
      return;
    }
    const controller = new AbortController();
    inFlight.current = controller;
    const settle = (next: RunStopState) => {
      if (controller.signal.aborted) return;
      inFlight.current = undefined;
      setHeld({ runId, state: next });
    };
    setHeld({ runId, state: { kind: 'asking' } });
    stop(runId, controller.signal).then(
      (answer) => settle({ kind: answer }),
      (error: unknown) =>
        settle({ kind: 'failed', message: messageOf(error, NO_ANSWER) }),
    );
  };
  return { state, ask };
}
