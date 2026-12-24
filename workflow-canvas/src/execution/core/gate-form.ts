// SPDX-License-Identifier: Apache-2.0
import type { GateAnswer } from './gate-answer';
import type { GateFields } from './run-follow';
import { formatElapsed } from './run-progress';

/** What the form shows of the answer it sent last. */
export type GateSendState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'sending' }
  | { readonly kind: 'sent' }
  // The server refused the answer because it cannot check the workflow of the run: the form is not available.
  // `from` says what told the form: its own read of the run, which a later read can undo, or a refused answer.
  | { readonly kind: 'unverified'; readonly from: 'read' | 'answer' }
  | { readonly kind: 'refused'; readonly message: string };

/** What the form keeps for a stage and pass, above the panel so that it outlives a pick of another stage. */
export interface GateHeld {
  readonly note: string;
  readonly answers: Readonly<Record<string, string>>;
  readonly send: GateSendState;
}

export const NOTHING_HELD: GateHeld = {
  note: '',
  answers: {},
  send: { kind: 'idle' },
};

/** The wait of a gate: 60 minutes. */
const GATE_WAIT_MS = 60 * 60 * 1000;

export const GATE_SENDING = 'Sending.';
export const GATE_SENT = 'Sent. The gate has taken the answer.';

// A post that gets no answer (status 0), such as a dropped connection, may come after the owner took the answer.
export const GATE_MAYBE_SENT =
  'The page did not hear back, so the answer may have been taken. The run shows whether it was.';

/** The line for a gate this server cannot answer: it did not start the run. */
export const GATE_NOT_OPEN =
  'This run takes its answers in the window or terminal that started it. This page can only read it.';

/** What a stage that waits says when the server could not check the workflow of its run, so it knows no form. */
export const GATE_UNVERIFIED =
  'The form is not available: the server could not check the workflow of this run.';

/** What a gate that waits says when this page has stopped following its run: it can not read or answer the gate. */
export const GATE_NOT_ANSWERABLE =
  'This page is not following this run, so it can not answer this gate. Follow the run again, or reload the page.';

export const GATE_READ_FAILED =
  'The page could not read what this gate asks. It tries again.';

/**
 * The time left of the 60 minutes, as `Time left 59:12`, or nothing when the stage has no end. For display only: the
 * run counts the 60 minutes on the clock of its owner, so after a suspend the two can differ.
 */
export function gateTimeLeft(
  endsAt: number | undefined,
  nowMs: number,
): string | undefined {
  if (endsAt === undefined) return undefined;
  return endsAt <= nowMs
    ? 'The time is up. The run decides what happens next.'
    : `Time left ${formatElapsed(Math.min(endsAt - nowMs, GATE_WAIT_MS))}`;
}

/**
 * The outcome as the form shows it: without the characters that [Typed text] refuses, which are the control
 * characters other than tab and line feed and the format characters other than the two joiners.
 */
export function shownGateText(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}]/gu, (char) =>
    ['\t', '\n', '\u200c', '\u200d'].includes(char) ? char : '',
  );
}

/** Whether the form draws its controls: the server can take the answer, and the stage says which kind it is (an input has a question). */
export function gateTakesAnswer(gate: GateFields): boolean {
  return (
    gate.answerOpen === true &&
    (gate.kind === 'human_review' ||
      (gate.kind === 'human_input' && hasQuestions(gate)))
  );
}

/** The text typed for a question, or none: an output name such as `constructor` is not a key the object inherits. */
export function answerOf(
  answers: Readonly<Record<string, string>>,
  name: string,
): string {
  return Object.hasOwn(answers, name) ? (answers[name] ?? '') : '';
}

/** The longest text a person may type at a gate, in code points. */
export const GATE_TEXT_LONGEST = 2048;

export const GATE_TEXT_TOO_LONG = `Use at most ${GATE_TEXT_LONGEST} characters.`;

/** Whether a text is over the longest the server takes, counted in code points as it counts them. */
export function tooLong(text: string): boolean {
  return [...text].length > GATE_TEXT_LONGEST;
}

export const GATE_TEXT_REFUSED =
  'Remove the characters the server refuses: control characters other than tab and line feed, and invisible format characters.';

// A surrogate that has no partner, which the server refuses too.
const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** What is wrong with a text before it is sent, in the server's own rules: too long, or holding a refused character. */
export function textProblem(text: string): string | undefined {
  if (tooLong(text)) return GATE_TEXT_TOO_LONG;
  if (shownGateText(text) !== text || LONE_SURROGATE.test(text)) {
    return GATE_TEXT_REFUSED;
  }
  return undefined;
}

/** Whether the input has a question to answer. An empty text is an answer, so no text is asked for. */
export function hasQuestions(gate: GateFields): boolean {
  return (gate.questions ?? []).length > 0;
}

/** The answer of a review: its decision, and the note when the stage has a note path and a note was typed. */
export function reviewAnswer(
  gate: GateFields,
  decision: 'approve' | 'reject',
  note: string,
): GateAnswer {
  return gate.notePath !== undefined && note.trim() !== ''
    ? { decision, note }
    : { decision };
}

/** The answer of an input: one text for each question, and no other key. */
export function inputAnswer(
  gate: GateFields,
  answers: Readonly<Record<string, string>>,
): GateAnswer {
  return {
    answers: Object.fromEntries(
      (gate.questions ?? []).map((question) => [
        question.name,
        answerOf(answers, question.name),
      ]),
    ),
  };
}
