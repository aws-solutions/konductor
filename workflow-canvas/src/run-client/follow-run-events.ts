// SPDX-License-Identifier: Apache-2.0
import { canRetryStatus } from '../api/api';
import type { Scheduler } from '../execution/core/ports';
import { applyRunEvents, type FollowedRun } from '../execution/core/run-follow';
import { applyRunState, type RunState } from '../execution/core/run-state';
import { POLL_REQUEST_LIMIT_MS, type ReadRunState } from './poll-run';
import { MAX_FAILURES_IN_A_ROW, retryDelay, withLimit } from './read-retry';
import {
  parseRunEventsAnswer,
  type RunEventsAnswer,
} from './run-events-answer';

/** How long the server may hold a call open, in seconds. The contract allows 25. */
export const LONG_POLL_WAIT_S = 20;

/** How long one call may take before it is given up on, past the wait. */
export const REQUEST_LIMIT_MS = (LONG_POLL_WAIT_S + 10) * 1000;

/** The least time between two calls that bring nothing new. */
export const MIN_POLL_GAP_MS = 1000;

/**
 * The answers in a row with no events and no end after which the follower
 * reads the run itself. Three sees a lagging log within seconds and costs a
 * quiet run one read a minute.
 */
export const QUIET_ANSWERS_BEFORE_RUN_READ = 3;

export {
  MAX_FAILURES_IN_A_ROW,
  RETRY_FIRST_MS,
  RETRY_MAX_MS,
} from './read-retry';

/**
 * How long the server keeps a finished run's console lines, from its
 * `run_finished`. The last read must come inside it to get them.
 */
export const CONSOLE_GRACE_MS = 60_000;

const UNREACHABLE =
  'The server did not answer. Check that it is still running.';
const UNREADABLE = 'The events of the run could not be read.';

/** What the follower reads of an HTTP reply. A `Response` is one. */
export interface EventsReply {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}

/**
 * Reads `GET /api/runs/{id}/events` for one session, with `after` and
 * `wait`, and resolves to the reply, like `fetch`. The module that holds the
 * session token builds it, so the follower never sees the token, and
 * `runEventsPath` gives it the path. It must reject when its signal aborts,
 * as `fetch` does.
 */
export type ReadEvents = (
  runId: string,
  after: number,
  wait: number,
  signal: AbortSignal,
) => Promise<EventsReply>;

/** The path of `GET /api/runs/{id}/events`, with the run id as one segment. */
export function runEventsPath(
  runId: string,
  after: number,
  wait: number,
): string {
  return `/api/runs/${encodeURIComponent(runId)}/events?after=${after}&wait=${wait}`;
}

/** The ports of the follower: the session's reads and the clock. */
export interface RunEventsPorts {
  readonly readEvents: ReadEvents;
  /**
   * Reads the run itself, for a run whose events stay quiet. Without it the
   * follower reads only the events.
   */
  readonly readRunState?: ReadRunState | undefined;
  readonly scheduler: Scheduler;
  /** The time now, in milliseconds. */
  readonly now: () => number;
}

/** What `followRunEvents` needs. */
export interface FollowEventsRequest {
  readonly ports: RunEventsPorts;
  readonly runId: string;
  /** What is known of the run so far; its `next` is the first `after`. */
  readonly from: FollowedRun;
  /** Gets the run after each answer that brought events. Must not throw. */
  readonly onRun: (run: FollowedRun) => void;
  /** Aborting ends the follower at once, with no further `onRun`. */
  readonly signal: AbortSignal;
}

/**
 * How following ended, with what is known of the run. `finished` has no
 * `outcome` on the run when the server said the run ended but its
 * `run_finished` never came, so the caller reads the run instead.
 * `session_lost` is a 401: the server no longer knows the session, so the
 * caller drops it as for any other call that carries the token.
 */
export type FollowEnd =
  | { readonly kind: 'finished'; readonly run: FollowedRun }
  | { readonly kind: 'aborted'; readonly run: FollowedRun }
  | {
      readonly kind: 'failed' | 'session_lost';
      readonly run: FollowedRun;
      readonly message: string;
    };

type Read =
  | { readonly kind: 'answer'; readonly answer: RunEventsAnswer }
  | { readonly kind: 'retry'; readonly message: string }
  | { readonly kind: 'refused'; readonly message: string }
  | { readonly kind: 'session_lost'; readonly message: string };

/** The status of an answer that says the server no longer knows the session. */
const SESSION_LOST_STATUS = 401;

function errorTextOf(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const { error } = body as { error?: unknown };
  return typeof error === 'string' && error !== '' ? error : undefined;
}

async function bodyOrNothing(reply: EventsReply): Promise<unknown> {
  try {
    return await reply.json();
  } catch {
    return undefined;
  }
}

// A body that is not JSON is a bad reply, `undefined`, as in the HTTP
// adapter. Any other failure to read it, such as a dropped connection or an
// abort, is thrown, so it counts as no answer and is tried again.
async function jsonOf(
  reply: EventsReply,
  signal: AbortSignal,
): Promise<unknown> {
  try {
    return await reply.json();
  } catch (error) {
    if (error instanceof SyntaxError && !signal.aborted) return undefined;
    throw error;
  }
}

function failedReply(status: number, body: unknown): Read {
  const message = errorTextOf(body) ?? `The server answered ${status}.`;
  if (status === SESSION_LOST_STATUS) return { kind: 'session_lost', message };
  return canRetryStatus(status)
    ? { kind: 'retry', message }
    : { kind: 'refused', message };
}

// What one read of the events needs: the ports, the run and the signal.
type EventsRead = Pick<FollowEventsRequest, 'ports' | 'runId' | 'signal'>;

async function readOnce(
  { ports, runId, signal }: EventsRead,
  after: number,
  wait: number,
): Promise<Read> {
  try {
    return await withLimit(
      ports.scheduler,
      signal,
      REQUEST_LIMIT_MS,
      async (limited): Promise<Read> => {
        const reply = await ports.readEvents(runId, after, wait, limited);
        if (!reply.ok) {
          return failedReply(reply.status, await bodyOrNothing(reply));
        }
        const answer = parseRunEventsAnswer(await jsonOf(reply, limited));
        return answer
          ? { kind: 'answer', answer }
          : { kind: 'refused', message: UNREADABLE };
      },
    );
  } catch {
    return { kind: 'retry', message: UNREACHABLE };
  }
}

/**
 * Folds the ended state of a run into `run`, after one more read of the
 * events after `after`, at once. The state is written before the last
 * events, so a run that has just ended may still have some, and none is
 * folded in once the state has set the end. A failed read keeps the events
 * read so far; an aborted one folds nothing more.
 */
export async function foldEnd(
  request: EventsRead,
  run: FollowedRun,
  after: number,
  ended: RunState,
): Promise<FollowedRun> {
  const last = await readOnce(request, after, 0);
  const events =
    !request.signal.aborted && last.kind === 'answer' ? last.answer.events : [];
  return applyRunState(applyRunEvents(run, events), ended);
}

// The state `GET /api/runs/{id}` gives, when it says the run has ended. Any
// failure leaves it unknown, so the events are read on.
async function endedState({
  ports,
  runId,
  signal,
}: FollowEventsRequest): Promise<RunState | undefined> {
  const { readRunState } = ports;
  if (readRunState === undefined) return undefined;
  try {
    const reply = await withLimit(
      ports.scheduler,
      signal,
      POLL_REQUEST_LIMIT_MS,
      (limited) => readRunState(runId, limited),
    );
    return reply.ok && reply.state.status !== 'running'
      ? reply.state
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Follows the events of a run with the long poll of `GET /api/runs/{id}/events`
 * and folds each answer into the run with `applyRunEvents`. One call is in
 * flight at a time. A call that fails for a reason that can pass, such as no
 * answer or a 5xx, is tried again after a wait that doubles up to
 * `RETRY_MAX_MS`; any other failure ends the follower, and a 401 ends it
 * with `session_lost`.
 *
 * Once `run_finished` is read the follower stops, as no event comes after
 * it. An answer that says the run has finished may still lack the last
 * events, as `finished` can be set before `run_finished` is in the answer.
 * So the follower then makes one more read, at once, while the server still
 * keeps the console lines, and stops after it.
 *
 * A run whose log lags its state is answered with no events and no end until
 * the server can complete the log: while another run holds the workspace
 * lock, or for ever when the run folder cannot be written. So after
 * `QUIET_ANSWERS_BEFORE_RUN_READ` such answers in a row the follower reads
 * the run itself, as the contract asks. When that says the run has ended, it
 * reads the events once more at once, folds them and then the state into
 * the run, and stops.
 */
export async function followRunEvents(
  request: FollowEventsRequest,
): Promise<FollowEnd> {
  const { ports, onRun, signal } = request;
  let run = request.from;
  let after = run.next;
  let failures = 0;
  let quiet = 0;
  let lastReadBy: number | undefined;
  for (;;) {
    if (signal.aborted) return { kind: 'aborted', run };
    if (run.outcome) return { kind: 'finished', run };
    if (lastReadBy !== undefined && ports.now() >= lastReadBy) {
      return { kind: 'finished', run };
    }
    const started = ports.now();
    const read = await readOnce(
      request,
      after,
      lastReadBy === undefined ? LONG_POLL_WAIT_S : 0,
    );
    if (signal.aborted) return { kind: 'aborted', run };
    if (read.kind === 'refused') {
      return { kind: 'failed', run, message: read.message };
    }
    if (read.kind === 'session_lost') {
      return { kind: 'session_lost', run, message: read.message };
    }
    if (read.kind === 'retry') {
      failures += 1;
      if (failures >= MAX_FAILURES_IN_A_ROW) {
        return { kind: 'failed', run, message: read.message };
      }
      await ports.scheduler.wait(retryDelay(failures), signal);
      continue;
    }
    failures = 0;
    const { answer } = read;
    after = Math.max(after, answer.next);
    if (answer.events.length > 0) {
      quiet = 0;
      run = applyRunEvents(run, answer.events);
      onRun(run);
    }
    if (lastReadBy !== undefined) return { kind: 'finished', run };
    if (answer.finished) {
      lastReadBy = ports.now() + CONSOLE_GRACE_MS;
    } else if (answer.events.length === 0) {
      quiet += 1;
      if (quiet >= QUIET_ANSWERS_BEFORE_RUN_READ) {
        quiet = 0;
        const ended = await endedState(request);
        if (signal.aborted) return { kind: 'aborted', run };
        if (ended) {
          run = await foldEnd(request, run, after, ended);
          if (signal.aborted) return { kind: 'aborted', run };
          onRun(run);
          return { kind: 'finished', run };
        }
      }
      const gap = MIN_POLL_GAP_MS - (ports.now() - started);
      if (gap > 0) await ports.scheduler.wait(gap, signal);
    }
  }
}
