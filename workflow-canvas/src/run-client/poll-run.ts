// SPDX-License-Identifier: Apache-2.0
import { canRetryStatus } from '../api/api';
import type { Scheduler } from '../execution/core/ports';
import type { FollowedRun } from '../execution/core/run-follow';
import { applyRunState, type RunState } from '../execution/core/run-state';
import { MAX_FAILURES_IN_A_ROW, retryDelay, withLimit } from './read-retry';
import type { FollowEnd } from './follow-run-events';

/** How long one read of the run may take before it is given up on. */
export const POLL_REQUEST_LIMIT_MS = 15_000;

/** The least time between two reads of the run, as the contract asks for. */
export const POLL_GAP_MS = 1000;

/** The status of an answer that says the server no longer knows the session. */
const SESSION_LOST_STATUS = 401;

const UNREACHABLE =
  'The server did not answer. Check that it is still running.';

/**
 * What the poller reads of an answer to `GET /api/runs/{id}`: the state of
 * the run, or the status and the sentence of an answer that did not carry
 * one. The adapter reads the server's error, as `api/parse.ts` does for
 * every other call, so the poller needs nothing of the HTTP layer but
 * `canRetryStatus`.
 */
export type RunStateReply =
  | { readonly ok: true; readonly state: RunState }
  | {
      readonly ok: false;
      /** The HTTP status, or 0 when the server did not answer. */
      readonly status: number;
      readonly message: string;
    };

/**
 * Reads the state of a run, as `GET /api/runs/{id}` reports it. The module
 * that holds the session token builds it, so the poller never sees the
 * token. It rejects when its signal aborts, as `fetch` does, and a rejection
 * for any other reason counts as no answer.
 */
export type ReadRunState = (
  runId: string,
  signal: AbortSignal,
) => Promise<RunStateReply>;

/** The ports of the poller: the session's read of the run and the clock. */
export interface PollRunPorts {
  readonly readRunState: ReadRunState;
  readonly scheduler: Scheduler;
  /** The time now, in milliseconds. */
  readonly now: () => number;
}

/** What `pollRunState` needs. */
export interface PollRunRequest {
  readonly ports: PollRunPorts;
  readonly runId: string;
  /** What is known of the run so far, which each read is folded into. */
  readonly from: FollowedRun;
  /** Gets the run after each read that changed it. Must not throw. */
  readonly onRun: (run: FollowedRun) => void;
  /** Aborting ends the poller at once, with no further `onRun`. */
  readonly signal: AbortSignal;
}

type Read =
  | { readonly kind: 'state'; readonly state: RunState }
  | { readonly kind: 'retry'; readonly message: string }
  | { readonly kind: 'refused'; readonly message: string }
  | { readonly kind: 'session_lost'; readonly message: string };

function refusedBy(status: number, said: string): Read {
  const message = said === '' ? UNREACHABLE : said;
  if (status === SESSION_LOST_STATUS) {
    return { kind: 'session_lost', message };
  }
  return canRetryStatus(status)
    ? { kind: 'retry', message }
    : { kind: 'refused', message };
}

async function readOnce({
  ports,
  runId,
  signal,
}: PollRunRequest): Promise<Read> {
  try {
    const reply = await withLimit(
      ports.scheduler,
      signal,
      POLL_REQUEST_LIMIT_MS,
      (limited) => ports.readRunState(runId, limited),
    );
    return reply.ok
      ? { kind: 'state', state: reply.state }
      : refusedBy(reply.status, reply.message);
  } catch {
    return { kind: 'retry', message: UNREACHABLE };
  }
}

/**
 * Follows a run by reading `GET /api/runs/{id}`, for a server that does not
 * serve the event stream, and folds each answer into the run with
 * `applyRunState`. One read is in flight at a time and no two are less than
 * `POLL_GAP_MS` apart, so the rate is bounded however fast the server
 * answers. A read that fails for a reason that can pass, such as no answer
 * or a 5xx, is tried again after a wait that doubles up to `RETRY_MAX_MS`;
 * any other failure ends the poller, and a 401 ends it with `session_lost`.
 *
 * The poller stops as soon as a read says the run has ended, since that
 * answer carries the state of every stage and nothing can happen to a run
 * after it ends. A run that has already ended is therefore read once. There
 * are no console lines on this path, so there is nothing to wait out after
 * the end as the event follower does.
 *
 * It gives up at the same count of failures in a row as the event follower,
 * so a server that has gone away leaves the same `failed` state and the same
 * Follow again.
 */
export async function pollRunState(
  request: PollRunRequest,
): Promise<FollowEnd> {
  const { ports, onRun, signal } = request;
  let run = request.from;
  let failures = 0;
  for (;;) {
    if (signal.aborted) return { kind: 'aborted', run };
    if (run.outcome) return { kind: 'finished', run };
    const started = ports.now();
    const read = await readOnce(request);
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
    const next = applyRunState(run, read.state);
    if (next !== run) {
      run = next;
      onRun(run);
    }
    if (run.outcome) return { kind: 'finished', run };
    const gap = POLL_GAP_MS - (ports.now() - started);
    if (gap > 0) await ports.scheduler.wait(gap, signal);
  }
}
