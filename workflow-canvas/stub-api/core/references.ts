// SPDX-License-Identifier: Apache-2.0
import { REFERENCE_PATTERN_SOURCE, RUN_REFERENCE_SCOPE } from './contract.ts';

/** One reference in a prompt, as the author wrote it. */
export interface Reference {
  /** `run` for a param of the run, or the name of a stage. */
  scope: string;
  /** The param or output the reference names. */
  name: string;
  /** The reference as it is written, braces included. */
  text: string;
  /** Where it starts in the text it was read from. */
  at: number;
  /**
   * The place of this match among every reference-shaped match of the text,
   * escaped ones counted. A finding goes at the raw occurrence with the same
   * place.
   */
  ordinal: number;
}

const ALL_REFERENCES = new RegExp(REFERENCE_PATTERN_SOURCE, 'g');
const REFERENCE_AT = new RegExp(REFERENCE_PATTERN_SOURCE, 'y');

function referenceAt(text: string, at: number): string | undefined {
  REFERENCE_AT.lastIndex = at;
  return REFERENCE_AT.exec(text)?.[0];
}

/**
 * The references in a text, in the order they appear, and how many
 * reference-shaped matches it has in all. A run of backslashes directly
 * before a reference-shaped match is the escape: an odd run makes the braces
 * literal text, so the match is counted and not returned. Text that does not
 * match the pattern is left alone, so a JSON shape such as
 * `{severity, file, line}` and a number such as `{1.5}` are not references.
 */
export function scanReferences(text: string): {
  references: Reference[];
  total: number;
} {
  const references: Reference[] = [];
  let ordinal = 0;
  let at = 0;
  while (at < text.length) {
    let open = at;
    while (text[open] === '\\') open += 1;
    const slashes = open - at;
    const whole = text[open] === '{' ? referenceAt(text, open) : undefined;
    if (whole === undefined) {
      at = slashes > 0 ? open : at + 1;
      continue;
    }
    if (slashes % 2 === 0) {
      const dot = whole.indexOf('.');
      references.push({
        scope: whole.slice(1, dot),
        name: whole.slice(dot + 1, -1),
        text: whole,
        at: open,
        ordinal,
      });
    }
    ordinal += 1;
    at = open + whole.length;
  }
  return { references, total: ordinal };
}

/** The references of a text that are not escaped. */
export function referencesIn(text: string): Reference[] {
  return scanReferences(text).references;
}

/** Whether a reference names a param of the run rather than a stage. */
export function isRunReference(reference: Reference): boolean {
  return reference.scope === RUN_REFERENCE_SCOPE;
}

/**
 * Where to report a reference inside the source of the value it was read
 * from. A parsed prompt is not always its source, since a quoted scalar may
 * escape characters, so the source is searched for reference-shaped matches
 * and the one with the same place is taken, when the source has as many as
 * the text. Without that the caller falls back to the whole value, which
 * `undefined` asks for.
 */
export function placeInSource(
  source: string,
  ordinal: number,
  total: number,
): number | undefined {
  const found = [...source.matchAll(ALL_REFERENCES)];
  return found.length === total ? found[ordinal]?.index : undefined;
}
