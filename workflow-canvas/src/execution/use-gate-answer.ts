// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/api';
import { messageOf } from '../api/message-of';
import type { ReadRunState } from '../run-client/poll-run';
import { GATE_MAYBE_SENT, type GateSendState } from './core/gate-form';
import type { AnswerStage, GateAnswer } from './core/gate-answer';
import type { Scheduler } from './core/ports';
import type { FollowedStage, GateFields } from './core/run-follow';

/** The calls the form needs, given only by a server that lists `answerStage`. */
export interface GatePorts {
  readonly answer: AnswerStage;
  readonly readRunState: ReadRunState;
  readonly scheduler: Scheduler;
}

/** How long the page waits before it reads the run again for what a gate asks. */
export const GATE_READ_MS = 3000;

const IDLE: GateSendState = { kind: 'idle' };

interface Held<T> {
  readonly key: string;
  readonly value: T;
}

/** What the form shows of the gate, and the way to answer it. */
export interface GateAnswering {
  /** What the gate asks, or `undefined` until the run has been read for it. */
  readonly gate: GateFields | undefined;
  readonly send: GateSendState;
  readonly submit: (answer: GateAnswer) => void;
}

/**
 * Gives the form what the waiting stage asks, and sends its answer. The event stream carries only `wait_ends_at`, so
 * a stage that waits with no `instruction` is read from the run, at once and again every `GATE_READ_MS` until a read
 * of the same pass says it waits. The read is aborted when the run, the stage or the pass changes, and a send in
 * flight only on unmount.
 */
export function useGateAnswer({
  ports,
  runId,
  stage,
}: {
  readonly ports: GatePorts;
  readonly runId: string | undefined;
  readonly stage: FollowedStage;
}): GateAnswering {
  const key = `${runId ?? ''}:${stage.name}:${stage.iteration ?? 1}`;
  const known = stage.instruction !== undefined;
  const [read, setRead] = useState<Held<GateFields>>();
  const [sends, setSends] = useState<Readonly<Record<string, GateSendState>>>(
    {},
  );
  const [reread, setReread] = useState(0);
  const inFlight = useRef(new Map<string, AbortController>());

  useEffect(() => {
    if (known || runId === undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      while (!signal.aborted) {
        try {
          const reply = await ports.readRunState(runId, signal);
          const of = reply.ok ? reply.state.stages[stage.name] : undefined;
          if (
            of?.waiting === true &&
            of.instruction !== undefined &&
            (of.iteration ?? 1) === (stage.iteration ?? 1)
          ) {
            if (!signal.aborted) setRead({ key, value: of });
            return;
          }
        } catch {
          // The read is tried again below.
        }
        await ports.scheduler.wait(GATE_READ_MS, signal);
      }
    })();
    return () => controller.abort();
  }, [ports, runId, stage.name, stage.iteration, key, known, reread]);

  useEffect(() => {
    const flights = inFlight.current;
    return () => {
      for (const controller of flights.values()) controller.abort();
      flights.clear();
    };
  }, []);

  const hold = (at: string, value: GateSendState) =>
    setSends((held) => ({ ...held, [at]: value }));

  const submit = (answer: GateAnswer) => {
    if (runId === undefined || inFlight.current.has(key)) return;
    const controller = new AbortController();
    inFlight.current.set(key, controller);
    const settle = (value: GateSendState) => {
      if (controller.signal.aborted) return;
      inFlight.current.delete(key);
      hold(key, value);
    };
    hold(key, { kind: 'sending' });
    ports.answer(runId, stage.name, answer, controller.signal).then(
      () => settle({ kind: 'sent' }),
      (error: unknown) => {
        // A failure with no code of the API may come after the owner took the answer, so the run is read again
        // before it is asked twice. The typed text stays where it is.
        const code = error instanceof ApiError ? error.code : undefined;
        settle({
          kind: 'refused',
          message:
            code === undefined
              ? GATE_MAYBE_SENT
              : messageOf(error, GATE_MAYBE_SENT),
        });
        if (code === undefined || code === 'not_waiting') {
          setReread((asked) => asked + 1);
        }
      },
    );
  };

  return {
    gate: known ? stage : read?.key === key ? read.value : undefined,
    send: sends[key] ?? IDLE,
    submit,
  };
}
