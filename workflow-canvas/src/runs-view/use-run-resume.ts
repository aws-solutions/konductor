// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState } from 'react';
import {
  resumeRefusalOf,
  type Resumed,
  type ResumeRun,
  type RunResumeState,
} from './run-resume';

const IDLE: RunResumeState = { kind: 'idle' };

// The run an ask is of, so the refusal of one run is never shown for another.
interface Held {
  readonly runId: string;
  readonly state: RunResumeState;
}

/** The ask to resume the opened run, and the way to make it. */
export interface RunResume {
  readonly state: RunResumeState;
  /** Asks the server to resume the run. It does nothing while an ask is in flight. */
  ask(): void;
}

/**
 * Asks the server to resume the run `runId` through `resume`, and hands the
 * new run to `onResumed`. The ask in flight is aborted when the run changes
 * and on unmount, and no state is set after that.
 */
export function useRunResume({
  resume,
  runId,
  onResumed,
}: {
  /** `undefined` for a server that does not serve the call. */
  readonly resume: ResumeRun | undefined;
  readonly runId: string | undefined;
  readonly onResumed: (resumed: Resumed) => void;
}): RunResume {
  const [held, setHeld] = useState<Held>();
  const inFlight = useRef<AbortController>(undefined);
  const told = useRef(onResumed);
  useEffect(() => {
    told.current = onResumed;
  });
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
      resume === undefined ||
      runId === undefined ||
      inFlight.current !== undefined
    ) {
      return;
    }
    const controller = new AbortController();
    inFlight.current = controller;
    setHeld({ runId, state: { kind: 'asking' } });
    resume(runId, controller.signal).then(
      (resumed) => {
        if (controller.signal.aborted) return;
        inFlight.current = undefined;
        setHeld(undefined);
        told.current(resumed);
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        inFlight.current = undefined;
        setHeld({
          runId,
          state: { kind: 'refused', refusal: resumeRefusalOf(error) },
        });
      },
    );
  };
  return { state, ask };
}
