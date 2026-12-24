// SPDX-License-Identifier: Apache-2.0

// One plain sentence for each reason the contract names, from its list under
// **How a run goes**.
const SENTENCES: Readonly<Record<string, string>> = {
  RESULT_MISSING:
    'The agent ended without the result line that says how the stage went. The Agent tab shows anything it printed.',
  RESULT_INVALID: 'The result line of the session is not valid.',
  RESULT_FAILURE: 'The agent reported that it could not do the work.',
  SESSION_FAILED:
    'The session could not start, its agent was not found, or it ended with an error.',
  REJECTED: 'A person rejected this stage.',
  NEEDS_PERSON:
    'This gate needed a person, and none could be asked: the run had no terminal to ask at, the input ended, or the test script had no usable answer for it.',
  TIMEOUT: 'The stage, or one of its checks, ran out of time.',
  OUTPUT_MISSING: 'A file that the stage must leave behind does not exist.',
  OUTPUT_UNCHANGED:
    'A file that the stage must leave behind was not created or changed by the stage.',
  CHECK_FAILED: 'A check that the stage must pass failed.',
  STOPPED: 'The run was stopped while this stage ran, or before it started.',
  LOOP_EXHAUSTED:
    'The stage failed on the last pass its loop allows, so the loop ran out of passes.',
};

/**
 * The sentence that says what a reason code means, or `undefined` for a code
 * this page does not know: a later release may add reasons, and the page then
 * shows the code as it is.
 */
export function reasonSentence(code: string): string | undefined {
  return Object.hasOwn(SENTENCES, code) ? SENTENCES[code] : undefined;
}
