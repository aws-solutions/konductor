// SPDX-License-Identifier: Apache-2.0

/** The workflow name rule of the contract: what a file may be called. */
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** The rule as a person reads it, for the error under a name field. */
export const NAME_RULE =
  'Use 1 to 64 lowercase letters, numbers, or hyphens, starting with a letter or number.';

/**
 * The error to show under a name, or nothing when the name fits the rule.
 * `empty` is what to say for no name at all, which each dialog words in its
 * own terms.
 */
export function nameErrorOf(name: string, empty: string): string | undefined {
  if (name === '') return empty;
  return NAME_PATTERN.test(name) ? undefined : NAME_RULE;
}
