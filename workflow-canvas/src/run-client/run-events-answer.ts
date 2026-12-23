// SPDX-License-Identifier: Apache-2.0
import { isStageOutputs, type RunEvent } from '../execution/core/run-follow';
import { timestampMs } from '../execution/core/timestamp';
import { fitsRow, GATE_TABLE } from '../execution/core/gate-rules';

/** The answer of `GET /api/runs/{id}/events`, as `api/openapi.yaml` gives it. */
export interface RunEventsAnswer {
  readonly events: readonly RunEvent[];
  /** The `seq` to send as `after` next time. */
  readonly next: number;
  /** True once the run is `passed` or `halted`. */
  readonly finished: boolean;
}

const KNOWN_TYPES: ReadonlySet<string> = new Set([
  'stage_state',
  'console',
  'loop_repeat',
  'run_finished',
]);
const STAGE_STATUSES: ReadonlySet<unknown> = new Set([
  'running',
  'waiting',
  'passed',
  'blocked',
]);
const RUN_STATUSES: ReadonlySet<unknown> = new Set(['passed', 'halted']);

type Fields = Readonly<Record<string, unknown>>;

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWholeAtLeast(value: unknown, least: number): value is number {
  return Number.isInteger(value) && (value as number) >= least;
}

function isText(value: unknown): value is string {
  return typeof value === 'string';
}

// A time of the contract, read by the same strict parser the reducer uses.
function isTimestamp(value: unknown): value is string {
  return isText(value) && timestampMs(value) !== undefined;
}

// The contract requires `at`, but an event without a readable one still moves
// the stage: only its time is lost, and the page then times what it watched.
// It requires `outputs` on a `passed` event too, but an older server sends
// none, so only a `passed` event whose list is not a list of paths is one
// this page does not read. The contract keeps the list empty until a stage
// passes, so on another status it is dropped and the stage still moves, as
// the read of the run does.
function stageStateOf(seq: number, fields: Fields): RunEvent | undefined {
  const { stage, status, reason, at, outputs, detail, iteration } = fields;
  const waitEndsAt = fields.wait_ends_at;
  if (!isText(stage) || !STAGE_STATUSES.has(status)) return undefined;
  // A stage that is `waiting` for a person reads as `running`. Its wait ends at a time of the contract, and one that
  // is there, on any status, and cannot be read is an event this page does not read.
  const waiting = status === 'waiting';
  if (
    !fitsRow(waiting ? GATE_TABLE.eventWaiting : GATE_TABLE.eventIdle, fields)
  ) {
    return undefined;
  }
  if (status === 'blocked' && !isText(reason)) return undefined;
  if (status !== 'blocked' && reason !== undefined) return undefined;
  const passed = status === 'passed';
  if (passed && outputs !== undefined && !isStageOutputs(outputs)) {
    return undefined;
  }
  return {
    seq,
    type: 'stage_state',
    stage,
    status: waiting ? 'running' : (status as 'running' | 'passed' | 'blocked'),
    ...(waiting ? { waiting: true as const } : {}),
    ...(waiting && isTimestamp(waitEndsAt) ? { wait_ends_at: waitEndsAt } : {}),
    ...(isText(reason) ? { reason } : {}),
    ...(isTimestamp(at) ? { at } : {}),
    ...(passed && isStageOutputs(outputs) ? { outputs } : {}),
    ...(status === 'blocked' && isText(detail) ? { detail } : {}),
    // A pass the page cannot read is left out, and the stage still moves.
    ...(isWholeAtLeast(iteration, 1) && iteration <= 20 ? { iteration } : {}),
  };
}

function loopRepeatOf(seq: number, fields: Fields): RunEvent | undefined {
  const { entry, tail, iteration, reason } = fields;
  if (!isText(entry) || !isText(tail) || !isText(reason)) return undefined;
  if (!isWholeAtLeast(iteration, 2) || iteration > 20) return undefined;
  return { seq, type: 'loop_repeat', entry, tail, iteration, reason };
}

function consoleOf(seq: number, fields: Fields): RunEvent | undefined {
  const { stage, n, text } = fields;
  if (!isText(stage) || !isWholeAtLeast(n, 1) || !isText(text)) {
    return undefined;
  }
  return { seq, type: 'console', stage, n, text };
}

function runFinishedOf(seq: number, fields: Fields): RunEvent | undefined {
  const { at, status, exit_code } = fields;
  if (!isTimestamp(at) || !RUN_STATUSES.has(status)) return undefined;
  if (!isWholeAtLeast(exit_code, 0)) return undefined;
  return {
    seq,
    type: 'run_finished',
    at,
    status: status as 'passed' | 'halted',
    exit_code: exit_code as number,
  };
}

// An event of a type this page does not know keeps only `seq` and `type`, as
// the contract's `LaterEvent` checks nothing else.
function eventOf(value: unknown): RunEvent | undefined {
  if (!isFields(value)) return undefined;
  const { seq, type } = value;
  if (!isWholeAtLeast(seq, 1) || !isText(type) || type === '') return undefined;
  if (!KNOWN_TYPES.has(type)) return { seq, type };
  if (type === 'stage_state') return stageStateOf(seq, value);
  if (type === 'console') return consoleOf(seq, value);
  if (type === 'loop_repeat') return loopRepeatOf(seq, value);
  return runFinishedOf(seq, value);
}

/**
 * Reads a body as an events answer, or `undefined` when it is not one: a
 * field is missing or of the wrong kind, an event of a known type is
 * malformed, the `seq` of the events does not go up, or `next` is below the
 * last of them.
 */
export function parseRunEventsAnswer(
  body: unknown,
): RunEventsAnswer | undefined {
  if (!isFields(body) || !Array.isArray(body.events)) return undefined;
  const { next, finished } = body;
  if (!isWholeAtLeast(next, 0) || typeof finished !== 'boolean') {
    return undefined;
  }
  const events: RunEvent[] = [];
  for (const value of body.events) {
    const event = eventOf(value);
    const last = events.at(-1)?.seq ?? 0;
    if (event === undefined || event.seq <= last) return undefined;
    events.push(event);
  }
  if (next < (events.at(-1)?.seq ?? 0)) return undefined;
  return { events, next, finished };
}
