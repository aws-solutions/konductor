// SPDX-License-Identifier: Apache-2.0
import { scalar } from './scalar-text';
import { entryOf, writtenAs } from './source-readback';
import type { Written } from './stage-text';
import {
  isMap,
  parseDocument,
  textScalar,
  uniquePair,
  type SourcePatch,
} from './yaml-source';

/** The longest `intent.outcome` the contract takes, in code points. */
export const OUTCOME_LONGEST = 300;

/**
 * The outcome a blank recipe starts with. The file needs one, but it is an
 * ask to the person, so the page shows it as a placeholder, not a value.
 */
export const BLANK_OUTCOME = 'Say what the run must achieve.';

/** The outcome as the page shows it: empty while it is still `BLANK_OUTCOME`. */
export function shownOutcome(outcome: string): string {
  return outcome === BLANK_OUTCOME ? '' : outcome;
}

/**
 * Why `outcome` cannot be the outcome of a recipe, or `undefined`. It judges
 * the value as the page shows it, so the untouched blank ask counts as empty.
 */
export function outcomeError(outcome: string): string | undefined {
  if (shownOutcome(outcome).trim() === '') return BLANK_OUTCOME;
  if (/[\r\n]/.test(outcome)) return 'Write the outcome on one line.';
  return [...outcome].length > OUTCOME_LONGEST
    ? `Use at most ${OUTCOME_LONGEST} characters.`
    : undefined;
}

const LAYOUT =
  'The outcome uses a layout the editor cannot keep byte for byte. Change it in the YAML tab.';

// The range of the `intent.outcome` value, or why it cannot be rewritten in
// place. Only a scalar written on one line is replaced: a block or folded one
// spans lines, and its range takes in the line break after it.
function outcomeSpot(text: string): readonly [number, number] | string {
  const document = parseDocument(text, { uniqueKeys: false });
  if (document.errors.length > 0 || !isMap(document.contents)) return LAYOUT;
  const intent = uniquePair(document.contents, 'intent');
  if (intent === 'duplicate' || !intent || !isMap(intent.value)) return LAYOUT;
  const outcome = uniquePair(intent.value, 'outcome');
  if (outcome === 'duplicate' || !outcome) return LAYOUT;
  const value = textScalar(outcome.value);
  if (!value) return LAYOUT;
  const raw = text.slice(value.range[0], value.range[1]);
  return raw.includes('\n') || raw.includes('\r') ? LAYOUT : value.range;
}

/** Why the outcome of this text cannot be edited here, or `undefined`. */
export function outcomeLayoutBlocker(text: string): string | undefined {
  const spot = outcomeSpot(text);
  return typeof spot === 'string' ? spot : undefined;
}

const readOutcome = (value: unknown) => {
  const outcome = entryOf(entryOf(value, 'intent'), 'outcome');
  return typeof outcome === 'string' ? outcome : undefined;
};

/** The text with `intent.outcome` set to `outcome`, and every other byte kept. */
export function withOutcome(text: string, outcome: string): Written {
  const error = outcomeError(outcome);
  if (error !== undefined) return { ok: false, reason: error };
  const spot = outcomeSpot(text);
  if (typeof spot === 'string') return { ok: false, reason: spot };
  const patch: SourcePatch = {
    start: spot[0],
    end: spot[1],
    text: scalar(outcome),
  };
  return writtenAs(text, [patch], outcome, readOutcome, LAYOUT);
}
