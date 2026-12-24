// SPDX-License-Identifier: Apache-2.0
import type { GateFields, GateQuestion } from './run-follow';
import { timestampMs } from './timestamp';

/**
 * The fields a server may send of a gate, as the contract has them
 * (`RunStage` and `StageStateEvent` in api/openapi.yaml), in one table. A
 * waiting stage, a stage that is not waiting and an event each have a row;
 * the run read and the event parser both check against it, so a field the
 * contract requires, allows or forbids is decided in one place.
 */
export type GateField =
  | 'wait_ends_at'
  | 'answer_open'
  | 'instruction'
  | 'outcome'
  | 'questions'
  | 'note_path';

export type Presence = 'required' | 'allowed' | 'forbidden';
/** A field a row leaves out is not checked: a client ignores a field it does not know. */
export type GateRow = Readonly<Partial<Record<GateField, Presence>>>;

// The `OutputName` and `Path` schemas of the contract.
const OUTPUT_NAME = /^[a-z][a-z0-9-]{0,63}$/;
const PATH =
  /^(?![A-Za-z]:)(?!\/)(?:(?!\.{1,2}(?:\/|$))[^\\/\x00-\x1f\x7f-\x9f]+)(?:\/(?!\.{1,2}(?:\/|$))[^\\/\x00-\x1f\x7f-\x9f]+)*$/;

// A length of the contract counts Unicode code points, not UTF-16 units.
function text(max: number): (value: unknown) => boolean {
  return (value) => {
    if (typeof value !== 'string') return false;
    const length = [...value].length;
    return length >= 1 && length <= max;
  };
}

function questionsOk(value: unknown): boolean {
  if (!Array.isArray(value) || value.length < 1 || value.length > 8) {
    return false;
  }
  const names = new Set<string>();
  for (const question of value as unknown[]) {
    if (typeof question !== 'object' || question === null) return false;
    const { name, path } = question as Record<string, unknown>;
    if (typeof name !== 'string' || !OUTPUT_NAME.test(name)) return false;
    if (typeof path !== 'string' || !PATH.test(path) || names.has(name)) {
      return false;
    }
    names.add(name);
  }
  return true;
}

/** What each field must be, by the contract. */
export const GATE_FIELD_OK: Readonly<
  Record<GateField, (value: unknown) => boolean>
> = {
  wait_ends_at: (value) =>
    typeof value === 'string' && timestampMs(value) !== undefined,
  answer_open: (value) => typeof value === 'boolean',
  instruction: text(2048),
  outcome: text(300),
  questions: questionsOk,
  note_path: (value) => typeof value === 'string' && PATH.test(value),
};

const WAITING = {
  wait_ends_at: 'required',
  answer_open: 'required',
  instruction: 'required',
  outcome: 'allowed',
} as const;

/**
 * A row for each kind of a waiting stage, one for a stage that does not wait
 * (`wait_ends_at` stays on it once it has waited) and one for an event, which
 * carries only the end of the wait.
 */
export const GATE_TABLE = {
  human_review: {
    ...WAITING,
    questions: 'forbidden',
    note_path: 'allowed',
  },
  human_input: {
    ...WAITING,
    questions: 'required',
    note_path: 'forbidden',
  },
  idle: {
    wait_ends_at: 'allowed',
    answer_open: 'forbidden',
    instruction: 'forbidden',
    outcome: 'forbidden',
    questions: 'forbidden',
    note_path: 'forbidden',
  },
  // A waiting stage whose workflow the server could not check: it says when the wait ends and that it takes no answer.
  unverified: {
    wait_ends_at: 'required',
    answer_open: 'required',
    instruction: 'forbidden',
    outcome: 'forbidden',
    questions: 'forbidden',
    note_path: 'forbidden',
  },
  eventWaiting: { wait_ends_at: 'required' },
  // The contract forbids it here; the page reads a readable one and drops it, so one stray field does not end the follow.
  eventIdle: { wait_ends_at: 'allowed' },
} as const satisfies Record<string, GateRow>;

/** The kind of a waiting stage that the server could not check the workflow of. */
export const UNVERIFIED_KIND = 'unknown';

/** The row for a stage of a read: a waiting stage must be a gate, and only a gate waits. */
export function stageRow(waiting: boolean, kind: unknown): GateRow | undefined {
  // Lenient on purpose: the contract allows the kind `unknown` only on a waiting stage, and a stage that is not waiting
  // is read as idle, as a stray `wait_ends_at` is, so one stray field does not end the follow.
  if (!waiting) return GATE_TABLE.idle;
  if (kind === UNVERIFIED_KIND) return GATE_TABLE.unverified;
  return kind === 'human_review' || kind === 'human_input'
    ? GATE_TABLE[kind]
    : undefined;
}

/** Whether the fields keep to the row: nothing required is missing, nothing forbidden is there, and each is of its form. */
export function fitsRow(
  row: GateRow,
  fields: Record<string, unknown>,
): boolean {
  return (Object.keys(row) as GateField[]).every((name) => {
    const value = fields[name];
    const presence = row[name]!;
    if (value === undefined) return presence !== 'required';
    return presence !== 'forbidden' && GATE_FIELD_OK[name](value);
  });
}

/** The gate fields of a stage that fits its row, in the form the page keeps. */
export function gateFieldsOfRow(
  fields: Record<string, unknown>,
  waiting: boolean,
): GateFields {
  const ends = fields.wait_ends_at;
  const out: {
    -readonly [K in keyof GateFields]: GateFields[K];
  } = {};
  if (typeof fields.kind === 'string') out.kind = fields.kind;
  if (!waiting) return out;
  out.waiting = true;
  out.waitEndsAt = timestampMs(ends as string)!;
  out.answerOpen = fields.answer_open as boolean;
  if (fields.instruction !== undefined) {
    out.instruction = fields.instruction as string;
  }
  if (fields.outcome !== undefined) out.outcome = fields.outcome as string;
  if (fields.questions !== undefined) {
    out.questions = (fields.questions as GateQuestion[]).map(
      ({ name, path }) => ({ name, path }),
    );
  }
  if (fields.note_path !== undefined) out.notePath = fields.note_path as string;
  return out;
}
