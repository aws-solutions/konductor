// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/api';
import { messageOf } from '../api/message-of';
import type { TrustHint } from '../api/types';
import {
  RunAlreadyActive,
  RunNeedsTrust,
  RunStartUnsure,
  type RunMemory,
} from '../execution/core';
import type { ReadTrust, RunParams, StartRun } from './run-params';
import type { RunStart } from './run-start';
import { expectsTerminalQuestion } from './trust-hint';

const START_FAILED = 'The run did not start.';

const IDLE: RunStart = { kind: 'idle' };

// The codes of an answer about trust. `trust_required` reaches the hook as
// `RunNeedsTrust`, and so does `trust_declined` when the server names the
// command; `trust_pending`, and a `trust_declined` of an older server with no
// command, reach it as the plain error of the call.
const TRUST_CODES: ReadonlySet<string> = new Set([
  'trust_required',
  'trust_declined',
  'trust_pending',
]);

function isTrustAnswer(error: unknown): boolean {
  return (
    error instanceof RunNeedsTrust ||
    (error instanceof ApiError && TRUST_CODES.has(error.code ?? ''))
  );
}

// The number the next refusal for trust has: the refusals in a row count up,
// and any other state starts again.
function nextRefusal(before: RunStart | undefined): number {
  return (before?.kind === 'trust' ? before.refusal : 0) + 1;
}

// What the person reads for a start that failed: the sentence of the error,
// with the next step for a server that may have stopped.
function startMessageOf(error: unknown): string {
  return error instanceof Error && error.message !== ''
    ? messageOf(error, START_FAILED)
    : START_FAILED;
}

// The server already had a run, so the view follows that one; its goal is
// not the text of the box. A refusal for trust carries the `fix` and the
// goal that was sent, so the same run can be asked for again, and counts the
// refusals in a row so a second one opens the dialog afresh. `asked` is set
// when the page showed the waiting dialog, so the refusal that follows knows
// a question was put and may not have been answered.
function stateOf(
  error: unknown,
  params: RunParams,
  before: RunStart | undefined,
  asked: boolean,
): RunStart {
  if (error instanceof RunAlreadyActive) {
    return { kind: 'going', runId: error.runId, joined: true };
  }
  if (error instanceof RunStartUnsure) {
    return { kind: 'unsure', message: error.message };
  }
  if (error instanceof RunNeedsTrust) {
    return {
      kind: 'trust',
      message: startMessageOf(error),
      fix: error.fix,
      goal: params.goal ?? '',
      params,
      refusal: nextRefusal(before),
      ...(asked ? { afterQuestion: true as const } : {}),
      ...(error.declined ? { declined: true as const } : {}),
      ...(error.reason !== undefined ? { reason: error.reason } : {}),
    };
  }
  return { kind: 'failed', message: startMessageOf(error) };
}

// The run that `memory` kept, as the page has it after a reload. This page
// load did not start it, so it counts as a run that was already going.
function recalled(memory: RunMemory | undefined): RunStart {
  const kept = memory?.recall();
  return kept === undefined
    ? IDLE
    : { kind: 'going', runId: kept, joined: true };
}

/**
 * Where the starts come from: one session's start call and its run memory. A
 * new one of either is another session, and so another workflow.
 */
interface StartSource {
  readonly start: StartRun;
  readonly memory: RunMemory | undefined;
}

function sameSource(a: StartSource, b: StartSource): boolean {
  return a.start === b.start && a.memory === b.memory;
}

// A state and the source it was read for, so a state of the session before
// this one is never shown.
interface Started {
  readonly source: StartSource;
  readonly start: RunStart;
}

/** The state of starting a run, and the ways to change it. */
export interface RunStartControls {
  readonly start: RunStart;
  /**
   * Starts a run with the params, the goal among them; does nothing while
   * another start is in flight. With the `trust` hint of the saved file, a
   * start that the hint says the terminal will ask about shows its dialog at
   * once, and the call is sent all the same: the server decides, and the
   * dialog goes with its answer. The hint is used once for a file: after
   * the server answered a start with it, a trust answer or a run, the page
   * no longer expects a question for that file until it is read again.
   */
  begin(params: RunParams, trust?: TrustHint): void;
  /**
   * Starts the same run again after a trust refusal, with a hint read now
   * through `read`: the bytes may have changed, and the terminal may or may
   * not be able to ask about them. While it reads, the start counts as in
   * flight, so a second press does nothing. A read that fails or finds no
   * hint starts with none. A change of source during the read starts nothing.
   */
  rerun(params: RunParams, read: ReadTrust | undefined): void;
  /**
   * Follows a run the server started for another call, as a resume does, and
   * keeps it for a reload. It does nothing while a start is in flight, and
   * says whether it took the run.
   */
  adopt(runId: string): boolean;
  /**
   * Drops the kept run id, without changing what the view shows, for a run
   * that has ended or is gone: a reload must not take it up again.
   */
  forget(): void;
  /**
   * Records that the dialog of this trust refusal was closed, so it stays
   * closed while the refusal is the one on show. A refusal that comes again
   * has a number of its own and opens the dialog.
   */
  closeTrust(refusal: number): void;
  /**
   * Opens the dialog of the trust refusal on show again, after it was closed.
   * The notice in the floor bar offers this: closing the dialog does not
   * trust the recipe, so the run is still waiting for the person and the way
   * back to the command has to stay open.
   */
  openTrust(): void;
}

/**
 * Holds the state of starting runs through `port.start`. A start in flight
 * is never joined by a second one, and unmounting aborts the call, after
 * which no state is set. A run id that `memory` kept is taken up in the
 * first render, as the page does after a reload, and then held here: the
 * view goes on showing that run even once the id has been forgotten, so
 * `forget` drops what a reload would take up and nothing else.
 *
 * A new `port.start` or `memory` is another workflow: the start in flight is
 * aborted, the run id the session before it kept is dropped, because it
 * belongs to the workflow that was left, and the state starts again from what
 * the new memory holds. No run of the session before it is shown under the
 * new one. As the other hooks of the page do, it reads those two by identity,
 * so a caller keeps them for as long as the session lives.
 */
export function useRunStart({
  port,
  memory,
}: {
  readonly port: { readonly start: StartRun };
  /** Keeps the run across a reload of the page. */
  readonly memory?: RunMemory;
}): RunStartControls {
  const source: StartSource = { start: port.start, memory };
  const [started, setStarted] = useState<Started>();
  // The run the memory of this source kept, read once when the source is
  // taken up and held from then on, so forgetting the id does not take the
  // run off the view.
  const [takenUp, setTakenUp] = useState<Started>(() => ({
    source,
    start: recalled(memory),
  }));
  const inFlight = useRef<AbortController>(undefined);
  const latest = useRef(source);
  const applied = useRef(source);
  const shown = useRef<RunStart>(IDLE);
  // The hints a start was answered with. A hint is one object per read of a
  // document, so a document read again carries a new one and is expected to
  // ask again. A set, not the last one: a Run again that reads a fresh hint
  // must not make an older one that was spent look new.
  const spent = useRef(new WeakSet<TrustHint>());

  useEffect(() => {
    latest.current = { start: port.start, memory };
  });

  // The abort and the forget of the session before this one, and the reading
  // of the new one. A render between the two sources shows no run at all.
  useEffect(() => {
    const previous = applied.current;
    if (sameSource(previous, { start: port.start, memory })) return;
    const next = { start: port.start, memory };
    applied.current = next;
    inFlight.current?.abort();
    inFlight.current = undefined;
    previous.memory?.forget();
    setStarted(undefined);
    setTakenUp({ source: next, start: recalled(memory) });
  }, [port.start, memory]);

  useEffect(() => () => inFlight.current?.abort(), []);

  // Sends the start, with the slot of `controller` already taken. `before` is
  // the state that was shown when the person pressed, read before it is
  // replaced, so a refusal knows whether the one before it was a refusal too.
  const send = useCallback(
    (
      controller: AbortController,
      now: StartSource,
      before: RunStart,
      params: RunParams,
      trust: TrustHint | undefined,
    ) => {
      const set = (start: RunStart) => setStarted({ source: now, start });
      // The hint that was read for this file is spent once the server has
      // answered with it, so a second start never promises a question the
      // server may no longer ask (a no it was given, a cooldown, a cap).
      const asks =
        expectsTerminalQuestion(trust) &&
        !(trust !== undefined && spent.current.has(trust));
      const spend = () => {
        if (trust !== undefined) spent.current.add(trust);
      };
      set(
        asks
          ? { kind: 'starting', asking: { refusal: nextRefusal(before) } }
          : { kind: 'starting' },
      );
      void now
        .start(params, controller.signal)
        .then((runId) => {
          if (controller.signal.aborted) return;
          spend();
          now.memory?.remember(runId);
          set({ kind: 'going', runId, joined: false });
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          if (isTrustAnswer(error)) spend();
          const state = stateOf(error, params, before, asks);
          if (state.kind === 'going') now.memory?.remember(state.runId);
          set(state);
        })
        .finally(() => {
          if (inFlight.current === controller) inFlight.current = undefined;
        });
    },
    [],
  );

  const begin = useCallback(
    (params: RunParams, trust?: TrustHint) => {
      if (inFlight.current) return;
      const controller = new AbortController();
      inFlight.current = controller;
      send(controller, latest.current, shown.current, params, trust);
    },
    [send],
  );

  const rerun = useCallback(
    (params: RunParams, read: ReadTrust | undefined) => {
      if (inFlight.current) return;
      const controller = new AbortController();
      inFlight.current = controller;
      const now = latest.current;
      const before = shown.current;
      if (read === undefined) {
        send(controller, now, before, params, undefined);
        return;
      }
      // The slot is held while the read goes on, so a second press does
      // nothing and a change of source aborts it. A read that fails is a page
      // that does not know, which starts with no hint.
      setStarted({ source: now, start: { kind: 'starting' } });
      void read(controller.signal)
        .catch(() => undefined)
        .then((trust) => {
          if (controller.signal.aborted) return;
          send(controller, now, before, params, trust);
        });
    },
    [send],
  );

  const adopt = useCallback((runId: string) => {
    if (inFlight.current) return false;
    const now = latest.current;
    now.memory?.remember(runId);
    setStarted({ source: now, start: { kind: 'going', runId, joined: true } });
    return true;
  }, []);

  const forget = useCallback(() => latest.current.memory?.forget(), []);

  const closeTrust = useCallback((refusal: number) => {
    setStarted((current) => {
      if (!current) return current;
      const { start } = current;
      if (start.kind === 'starting' && start.asking?.refusal === refusal) {
        return {
          source: current.source,
          start: { ...start, asking: { ...start.asking, closed: true } },
        };
      }
      if (start.kind !== 'trust' || start.refusal !== refusal) return current;
      return { source: current.source, start: { ...start, closed: true } };
    });
  }, []);

  const openTrust = useCallback(() => {
    setStarted((current) => {
      if (!current) return current;
      const { start } = current;
      if (start.kind !== 'trust' || start.closed !== true) return current;
      // The dialog of this refusal opens again, and the refusal keeps its
      // number, so closing it a second time still closes this one.
      const open = { ...start };
      delete open.closed;
      return { source: current.source, start: open };
    });
  }, []);

  const held =
    started && sameSource(started.source, source) ? started.start : undefined;
  const kept = sameSource(takenUp.source, source) ? takenUp.start : IDLE;
  const start = held ?? kept;
  // What the view shows now, for the next refusal to count from.
  shown.current = start;
  return { start, begin, rerun, adopt, forget, closeTrust, openTrust };
}
