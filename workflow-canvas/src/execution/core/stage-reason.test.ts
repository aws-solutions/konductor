// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { reasonSentence } from './stage-reason';

describe('reasonSentence', () => {
  it.each([
    'RESULT_MISSING',
    'RESULT_INVALID',
    'RESULT_FAILURE',
    'SESSION_FAILED',
    'TIMEOUT',
    'OUTPUT_MISSING',
    'OUTPUT_UNCHANGED',
    'CHECK_FAILED',
    'STOPPED',
  ])('says what %s means in one sentence', (code) => {
    expect(reasonSentence(code)).toMatch(/^[A-Z][^.]*\.$/);
  });

  it('says a stage blocked for STOPPED was stopped by a stop request', () => {
    expect(reasonSentence('STOPPED')).toBe(
      'The run was stopped while this stage ran, or before it started.',
    );
  });

  it.each(['OUT_OF_CREDIT', '', 'toString', '__proto__'])(
    'has no sentence for a code it does not know, such as %j',
    (code) => {
      expect(reasonSentence(code)).toBeUndefined();
    },
  );
});
