// SPDX-License-Identifier: Apache-2.0
import {
  codePointLength,
  isParamName,
  MAX_GOAL_CHARS,
  MAX_PARAM_CHARS,
  quoteValue,
} from '../core/contract.ts';
import { ApiError, badRequest } from '../core/errors.ts';
import type { StageAnswer } from '../core/workflow-api.ts';

/** Reads one value of a request body, or throws the error to answer with. */
export type Reader<T> = (value: unknown) => T;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const string: Reader<string> = (value) => {
  if (typeof value !== 'string') throw badRequest();
  return value;
};

export const optional =
  <T>(read: Reader<T>): Reader<T | undefined> =>
  (value) =>
    value === undefined ? undefined : read(value);

export const nullable =
  <T>(read: Reader<T>): Reader<T | null> =>
  (value) =>
    value === null ? null : read(value);

/** A string of `min` to `max` code points. */
export const boundedString =
  (min: number, max: number): Reader<string> =>
  (value) => {
    const text = string(value);
    const length = codePointLength(text);
    if (length < min || length > max) throw badRequest();
    return text;
  };

/** An object with exactly the fields of the shape, each read by its reader. */
export function object<T extends object>(shape: {
  [K in keyof T]-?: Reader<T[K]>;
}): Reader<T> {
  return (value) => {
    if (!isRecord(value)) throw badRequest();
    if (Object.keys(value).some((key) => !Object.hasOwn(shape, key))) {
      throw badRequest();
    }
    const read = {} as T;
    for (const key of Object.keys(shape) as (keyof T & string)[]) {
      read[key] = shape[key](value[key]);
    }
    return read;
  };
}

/**
 * The `params` of a run: a `goal` of 1 to 2048 characters, and any other
 * param by name, each of at most 64 KiB. Whether the workflow declares a
 * param is the API's question, not the reader's; this checks only the shape
 * of each value.
 */
const runParams: Reader<Record<string, string>> = (value) => {
  if (!isRecord(value)) throw badRequest();
  const badParams = (message: string) => new ApiError('bad_params', message);
  // The shape comes first: a value that is not a string is a malformed body,
  // whatever its key and whatever else is wrong.
  for (const given of Object.values(value)) string(given);
  const { goal, ...others } = value;
  if (goal === undefined) throw badParams('The run needs a goal.');
  const text = paramValue(goal, 'goal', MAX_GOAL_CHARS);
  if (isBlank(text)) throw badParams('The run needs a goal.');
  // A NUL cannot be passed to a program, so a session could not start with it.
  if (text.includes('\u0000')) {
    throw badParams('The goal cannot hold a NUL character.');
  }
  const params: Record<string, string> = { goal: text };
  // The engine checks the params in name order, so a run with two bad params gets the same message from both.
  const byName = Object.entries(others).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  for (const [name, given] of byName) {
    if (!isParamName(name)) {
      throw badParams(`${quoteValue(name)} is not a param name.`);
    }
    params[name] = paramValue(given, name, MAX_PARAM_CHARS);
    if (params[name].includes('\u0000')) {
      throw badParams(
        `The param ${quoteValue(name)} cannot hold a NUL character.`,
      );
    }
  }
  return params;
};

// The white space of Rust's `str::trim`, which the engine uses. JavaScript's `trim` differs from it on U+0085, which
// it keeps, and on U+FEFF, which it removes.
const BLANK =
  /^[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]*$/;

function isBlank(text: string): boolean {
  return BLANK.test(text);
}

// Every param is a string, within the limit for its name.
function paramValue(value: unknown, name: string, max: number): string {
  const text = string(value);
  if (codePointLength(text) > max) {
    throw new ApiError(
      'bad_params',
      `${quoteValue(name)} is longer than ${max} characters.`,
    );
  }
  return text;
}

export const readSessionRequest = object<{ code: string }>({
  code: boundedString(1, 256),
});

export const readSaveRequest = object<{
  name: string | undefined;
  text: string;
  base_hash: string | null;
}>({
  name: optional(string),
  text: string,
  base_hash: nullable(string),
});

export const readCheckRequest = object<{
  name: string | undefined;
  text: string;
}>({
  name: optional(string),
  text: string,
});

export const readRunRequest = object<{
  name: string | undefined;
  params: Record<string, string>;
}>({
  name: optional(string),
  params: runParams,
});

/** Reads the body of a stop request, which has no field. */
export const readStopRequest = object<Record<string, never>>({});

/** Reads the body of a resume request: the stage to start at, if one is named. */
export const readResumeRequest = object<{ from_stage: string | undefined }>({
  from_stage: optional(string),
});

/** The most bytes of UTF-8 that one typed message may have. */
export const MAX_INPUT_BYTES = 16 * 1024;

/**
 * A text that starts with `/` past white space and characters a reader shows
 * as nothing, or has an `@` at its start or after any character that is not a
 * letter or digit: an agent could read it as a command, a saved prompt or a
 * file to attach. `a@b.com` passes.
 */
const COMMAND_LIKE =
  /^[\p{White_Space}\p{Default_Ignorable_Code_Point}]*\/|(^|[^\p{Alphabetic}\p{N}])@/u;

/**
 * A typed message with nothing in it but white space and characters a reader
 * shows as nothing, as the engine reads it.
 */
const BLANK_INPUT = /^[\p{White_Space}\p{Default_Ignorable_Code_Point}]*$/u;

const readText = object<{ text: string }>({ text: string });

/**
 * Reads a typed message for a running stage: one string `text` of at most 16
 * KiB with no NUL, which does not start like a command.
 */
export function readStageInputRequest(body: unknown): { text: string } {
  const { text } = readText(body);
  if (
    Buffer.byteLength(text, 'utf8') > MAX_INPUT_BYTES ||
    text.includes('\u0000')
  ) {
    throw new ApiError(
      'bad_request',
      'A typed message must be at most 16384 bytes of UTF-8 and hold no NUL character.',
    );
  }
  if (BLANK_INPUT.test(text)) {
    throw new ApiError('bad_request', 'A typed message must not be blank.');
  }
  if (COMMAND_LIKE.test(text)) {
    throw new ApiError(
      'input_command',
      'A typed message may not start with `/` or hold an `@` that does not follow a letter or digit.',
    );
  }
  return { text };
}

// A surrogate that has no partner: a high one with no low one after it, or a low one with no high one before it.
const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

// Whether every string of a parsed body, keys included, is well formed UTF-16.
function wellFormed(value: unknown): boolean {
  if (typeof value === 'string') return !LONE_SURROGATE.test(value);
  if (Array.isArray(value)) return value.every(wellFormed);
  if (typeof value !== 'object' || value === null) return true;
  return Object.entries(value).every(
    ([key, item]) => !LONE_SURROGATE.test(key) && wellFormed(item),
  );
}

/**
 * Reads the body of an answer to a gate: a review has `decision` and an optional `note`, an input has `answers`. A body
 * with both shapes, or neither, or a key that is not named is `bad_request`, as is a value of the wrong type.
 */
export function readStageAnswerRequest(body: unknown): StageAnswer {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw badRequest();
  }
  const record = body as Record<string, unknown>;
  // The real server parses a body with a parser that refuses a lone surrogate, so the text is a bad body and not a bad answer.
  if (!wellFormed(record)) throw badRequest();
  const keys = Object.keys(record);
  if (keys.some((key) => !['decision', 'note', 'answers'].includes(key))) {
    throw badRequest();
  }
  const review = 'decision' in record || 'note' in record;
  const input = 'answers' in record;
  if (review === input) throw badRequest();
  if (input) {
    const answers = record['answers'];
    if (
      typeof answers !== 'object' ||
      answers === null ||
      Array.isArray(answers) ||
      !Object.values(answers).every((value) => typeof value === 'string')
    ) {
      throw badRequest();
    }
    return { answers: { ...(answers as Record<string, string>) } };
  }
  const { decision, note } = record;
  if (
    typeof decision !== 'string' ||
    (note !== undefined && typeof note !== 'string')
  ) {
    throw badRequest();
  }
  return note === undefined ? { decision } : { decision, note };
}

/** Reads the requested name of a copied library workflow. */
export const readLibraryCopyRequest = object<{ as: string }>({
  as: string,
});

/** Reads the name of a workflow to create, with the text to write in it. */
export const readCreateWorkflowRequest = object<{
  name: string;
  text: string;
}>({
  name: string,
  text: string,
});

/** Reads the name of a project or user workflow to open. */
export const readOpenWorkflowRequest = object<{ name: string }>({
  name: string,
});
