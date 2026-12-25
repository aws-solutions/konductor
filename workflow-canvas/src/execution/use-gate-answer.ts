// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/api';
import { messageOf } from '../api/message-of';
import {
  POLL_REQUEST_LIMIT_MS,
  type ReadRunState,
} from '../run-client/poll-run';
import { withLimit } from '../run-client/read-retry';
import {
  GATE_MAYBE_SENT,
  GATE_READ_FAILED,
  type GateSendState,
} from './core/gate-form';
import type { AnswerStage, GateAnswer } from './core/gate-answer';
import { UNVERIFIED_KIND } from './core/gate-rules';
import type { Scheduler } from './core/ports';
import type { FollowedStage, GateFields } from './core/run-follow';
import type { GateHeld } from './core/gate-form';

/** The calls the form needs, given only by a server that lists `answerStage`. */
export interface GatePorts {
  readonly answer: AnswerStage;
  readonly readRunState: ReadRunState;
  readonly scheduler: Scheduler;
}

/** What the run floor keeps of the form, for the stages and passes it has been asked about. */
export interface GateMemory {
  /** Told by the form when it goes with the keyboard inside it, so the floor can take the keyboard somewhere. */
  readonly onLeave: () => void;
  readonly held: Readonly<Record<string, GateHeld>>;
  readonly hold: (key: string, patch: Partial<GateHeld>) => void;
}

/** The ports of the form with the memory the floor lends it. */
export type GatePanelPorts = GatePorts & GateMemory;

const SESSION_LOST_STATUS = 401;

/** How long the page waits before it reads the run again for what a gate asks. */
export const GATE_READ_MS = 3000;

interface Held<T> {
  readonly key: string;
  readonly value: T;
}

/** What the form shows of the gate, and the way to answer it. */
export interface GateAnswering {
  /** What the gate asks, or `undefined` until the run has been read for it. */
  readonly gate: GateFields | undefined;
  /** Why the run could not be read for it, while that holds. */
  readonly readFailure: string | undefined;
  readonly send: GateSendState;
  readonly submit: (answer: GateAnswer) => void;
}

/**
 * Gives the form what the waiting stage asks, and sends its answer. The event stream carries only `wait_ends_at`, so
 * a stage that waits with no `instruction` is read from the run, at once and again every `GATE_READ_MS` until a read
 * of the same pass gives its `instruction`. The read is aborted when the run, the stage or the pass changes. A post is not
 * aborted when the form goes, because the owner may take the answer all the same.
 */
export function useGateAnswer({
  ports,
  runId,
  stage,
  send,
  setSend,
}: {
  readonly ports: GatePorts;
  readonly runId: string | undefined;
  readonly stage: FollowedStage;
  /** The state of the last answer of this stage and pass, which the floor keeps. */
  readonly send: GateSendState;
  readonly setSend: (send: GateSendState) => void;
}): GateAnswering {
  // Only the reads are depended on: the rest of `ports` changes with every key typed in the form.
  const { readRunState, scheduler } = ports;
  const key = `${runId ?? ''}:${stage.name}:${stage.iteration ?? 1}`;
  const known = stage.instruction !== undefined;
  const [read, setRead] = useState<Held<GateFields>>();
  const [failure, setFailure] = useState<Held<string>>();
  const inFlight = useRef(new Set<string>());
  const setSendRef = useRef(setSend);
  setSendRef.current = setSend;
  const sendRef = useRef(send);
  sendRef.current = send;
  const stageKindRef = useRef(stage.kind);
  stageKindRef.current = stage.kind;

  // What the form's own read said of the gate does not outlast a run read that gives the gate to the stage itself.
  useEffect(() => {
    if (
      known &&
      sendRef.current.kind === 'unverified' &&
      sendRef.current.from === 'read'
    ) {
      setSendRef.current({ kind: 'idle' });
    }
  }, [known]);

  useEffect(() => {
    if (known || runId === undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      while (!signal.aborted) {
        try {
          // A read that never answers counts as one that failed, as it does for the poller.
          const reply = await withLimit(
            scheduler,
            signal,
            POLL_REQUEST_LIMIT_MS,
            (limited) => readRunState(runId, limited),
          );
          if (!signal.aborted) {
            setFailure(reply.ok ? undefined : { key, value: reply.message });
          }
          // A lost session stays lost, as the poller takes it: the server's sentence stays on screen.
          if (!reply.ok && reply.status === SESSION_LOST_STATUS) return;
          const of = reply.ok ? reply.state.stages[stage.name] : undefined;
          if (
            of?.waiting === true &&
            (of.iteration ?? 1) === (stage.iteration ?? 1)
          ) {
            if (of.instruction !== undefined) {
              if (!signal.aborted) {
                setRead({ key, value: of });
                // A gate that the server can check after all is the form again, which the floor is told too.
                // An answer that was refused for it ends the form for the pass, and stays.
                const held = sendRef.current;
                const fromRead =
                  held.kind === 'unverified' && held.from === 'read';
                const staleKind =
                  held.kind === 'idle' &&
                  stageKindRef.current === UNVERIFIED_KIND;
                if (fromRead || staleKind) {
                  setSendRef.current({ kind: 'idle' });
                }
              }
              return;
            }
            // The server could not check the workflow. The run is read on, in case it can later.
            if (of.kind === UNVERIFIED_KIND && !signal.aborted) {
              setRead({ key, value: of });
              // Said above the panel too, so the notice of the floor stops asking for an answer.
              if (sendRef.current.kind !== 'unverified') {
                setSendRef.current({ kind: 'unverified', from: 'read' });
              }
            }
          }
        } catch {
          if (!signal.aborted) setFailure({ key, value: GATE_READ_FAILED });
        }
        await scheduler.wait(GATE_READ_MS, signal);
      }
    })();
    return () => controller.abort();
  }, [readRunState, scheduler, runId, stage.name, stage.iteration, key, known]);

  const submit = (answer: GateAnswer) => {
    // The floor keeps `sending` across a remount of the form, and the set stands for two clicks in one render.
    if (runId === undefined || inFlight.current.has(key)) return;
    if (send.kind === 'sending' || send.kind === 'sent') return;
    inFlight.current.add(key);
    const settle = (value: GateSendState) => {
      inFlight.current.delete(key);
      setSend(value);
    };
    setSend({ kind: 'sending' });
    ports.answer(runId, stage.name, answer, new AbortController().signal).then(
      () => settle({ kind: 'sent' }),
      (error: unknown) => {
        if (error instanceof ApiError && error.code === 'gate_unverified') {
          // Kept with the send state above the panel, so a pick of another stage keeps it.
          settle({ kind: 'unverified', from: 'answer' });
          return;
        }
        // A post that gets no answer (status 0), or a gateway's 5xx, may come after the owner took it. The typed text
        // stays where it is.
        const unheard =
          !(error instanceof ApiError) ||
          error.status === 0 ||
          error.status >= 500;
        settle({
          kind: 'refused',
          message: unheard
            ? GATE_MAYBE_SENT
            : messageOf(error, GATE_MAYBE_SENT),
        });
      },
    );
  };

  return {
    readFailure: known || failure?.key !== key ? undefined : failure.value,
    gate:
      send.kind === 'unverified'
        ? { kind: UNVERIFIED_KIND, waiting: true, answerOpen: false }
        : known
          ? stage
          : read?.key === key
            ? read.value
            : undefined,
    send,
    submit,
  };
}
