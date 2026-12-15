// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState } from 'react';
import {
  resumeRefusalOf,
  type ResumeRefusal,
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
 * new run to `onResumed`. The server may have started the new run already,
 * so an ask is not aborted when the run changes or on unmount: its state is
 * dropped, and a new run it started is still handed on, with `stillOpen`
 * false. A refusal that comes after the run changed goes to `onRefusedLate`,
 * since a refusal with no answer may hide a run that started.
 */
export function useRunResume({
  resume,
  runId,
  onResumed,
  onRefusedLate,
}: {
  /** `undefined` for a server that does not serve the call. */
  readonly resume: ResumeRun | undefined;
  readonly runId: string | undefined;
  readonly onResumed: (resumed: Resumed, stillOpen: boolean) => void;
  readonly onRefusedLate?: (refusal: ResumeRefusal, runId: string) => void;
}): RunResume {
  const [held, setHeld] = useState<Held>();
  const inFlight = useRef<AbortController>(undefined);
  const told = useRef(onResumed);
  const toldLate = useRef(onRefusedLate);
  useEffect(() => {
    told.current = onResumed;
    toldLate.current = onRefusedLate;
  });
  useEffect(
    () => () => {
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
        const stillOpen = inFlight.current === controller;
        if (stillOpen) {
          inFlight.current = undefined;
          setHeld(undefined);
        }
        told.current(resumed, stillOpen);
      },
      (error: unknown) => {
        if (inFlight.current !== controller) {
          toldLate.current?.(resumeRefusalOf(error), runId);
          return;
        }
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
