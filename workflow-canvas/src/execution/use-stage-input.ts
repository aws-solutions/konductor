// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/api';
import { messageOf } from '../api/message-of';
import type { ReadRunState } from '../run-client/poll-run';
import type { Scheduler } from './core/ports';
import {
  INPUT_COMMAND,
  INPUT_MAYBE_SENT,
  looksLikeCommand,
  type InputOpenRead,
  type InputSendState,
  type SendStageInput,
} from './core/stage-input';

/** The calls the box needs, given only by a server that lists `sendStageInput`. */
export interface StageInputPorts {
  readonly send: SendStageInput;
  readonly readRunState: ReadRunState;
  readonly scheduler: Scheduler;
}

/** How often the run is read again for `input_open` while the stage runs. */
export const INPUT_READ_MS = 5000;

// After these the server's state has moved on, so it is read again at once.
const REREAD_CODES: ReadonlySet<string> = new Set([
  'not_running',
  'input_off',
  'stage_ending',
]);

const UNREAD: InputOpenRead = { kind: 'unread' };
const IDLE: InputSendState = { kind: 'idle' };

interface Held<T> {
  readonly key: string;
  readonly value: T;
}

/** What the box shows of the stage's input, and the way to send to it. */
export interface StageInput {
  readonly read: InputOpenRead;
  readonly send: InputSendState;
  /** Sends `text`; `onSent` is told once the server queued it. */
  submit(text: string, onSent: () => void): void;
}

/**
 * Reads whether the stage takes typed messages, at once and every
 * `INPUT_READ_MS` while `active`, and sends what the person types. The event
 * stream does not carry `input_open`, so the run itself is read for it. The
 * reads are aborted when the run or the stage changes, the sends in flight
 * only on unmount, and each state is kept with the stage it is of.
 */
export function useStageInput({
  ports,
  runId,
  stage,
  active,
}: {
  readonly ports: StageInputPorts;
  readonly runId: string | undefined;
  readonly stage: string;
  /** Whether the stage is running and the recipe turns typing on for it. */
  readonly active: boolean;
}): StageInput {
  const key = `${runId ?? ''}:${stage}`;
  const [read, setRead] = useState<Held<InputOpenRead>>();
  const [sends, setSends] = useState<Readonly<Record<string, InputSendState>>>(
    {},
  );
  const [reread, setReread] = useState(0);
  const inFlight = useRef(new Map<string, AbortController>());
  // The last stage whose input was seen open, so a later closed read of it is its end.
  // shortcut: a page that never saw it open says INPUT_RUN_OFF; needs the server to say ending.
  const seenOpen = useRef<string>(undefined);

  useEffect(() => {
    if (!active || runId === undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      while (!signal.aborted) {
        let next: InputOpenRead;
        try {
          const reply = await ports.readRunState(runId, signal);
          const of = reply.ok ? reply.state.stages[stage] : undefined;
          const open = of?.inputOpen === true;
          if (open) seenOpen.current = key;
          // A read that lags the events does not have the stage running yet.
          next = !reply.ok
            ? { kind: 'failed' }
            : of?.status !== 'running'
              ? UNREAD
              : {
                  kind: 'read',
                  open,
                  ...(!open && seenOpen.current === key
                    ? { closed: true as const }
                    : {}),
                  ...(of.inputEndsAt === undefined
                    ? {}
                    : { endsAt: of.inputEndsAt }),
                };
        } catch {
          next = { kind: 'failed' };
        }
        if (signal.aborted) return;
        setRead({ key, value: next });
        await ports.scheduler.wait(INPUT_READ_MS, signal);
      }
    })();
    return () => controller.abort();
  }, [ports, runId, stage, key, active, reread]);

  useEffect(() => {
    const flights = inFlight.current;
    return () => {
      for (const controller of flights.values()) controller.abort();
      flights.clear();
    };
  }, []);

  const hold = (at: string, value: InputSendState) =>
    setSends((now) => ({ ...now, [at]: value }));

  const submit = (text: string, onSent: () => void) => {
    if (runId === undefined || inFlight.current.has(key)) return;
    if (looksLikeCommand(text)) {
      hold(key, {
        kind: 'refused',
        message: INPUT_COMMAND,
        code: 'input_command',
      });
      return;
    }
    const controller = new AbortController();
    inFlight.current.set(key, controller);
    const settle = (value: InputSendState) => {
      if (controller.signal.aborted) return;
      inFlight.current.delete(key);
      hold(key, value);
    };
    hold(key, { kind: 'sending' });
    ports.send(runId, stage, text, controller.signal).then(
      (queued) => {
        settle({ kind: 'sent', queued });
        if (!controller.signal.aborted) onSent();
      },
      (error: unknown) => {
        // A failure with no code of the API, a dropped connection or a 202
        // whose body does not read, may come after the server queued it.
        const code = error instanceof ApiError ? error.code : undefined;
        settle({
          kind: 'refused',
          message:
            code === undefined
              ? INPUT_MAYBE_SENT
              : messageOf(error, INPUT_MAYBE_SENT),
          ...(code === undefined ? {} : { code }),
        });
        if (code !== undefined && REREAD_CODES.has(code)) {
          setReread((asked) => asked + 1);
        }
      },
    );
  };

  return {
    read: read?.key === key ? read.value : UNREAD,
    send: sends[key] ?? IDLE,
    submit,
  };
}
