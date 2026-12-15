// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  BLANK_OUTCOME,
  OUTCOME_LONGEST,
  outcomeError,
  outcomeLayoutBlocker,
  shownOutcome,
  withOutcome,
} from './outcome-text';

const TEXT = [
  'format: konductor/1',
  'name: hello',
  'version: 0.1.0',
  'intent:',
  '  outcome: Add a greeting # what the run is for',
  '  accept:',
  '    - id: readme',
  '      file: README.md',
  'stages:',
  '  - name: draft',
  '    agent: k-developer',
  '    outcome: Add a greeting',
  '',
].join('\n');

describe('withOutcome', () => {
  it('changes only the intent outcome, and keeps its comment', () => {
    const written = withOutcome(TEXT, 'Say hello');

    expect(written).toEqual({
      ok: true,
      text: TEXT.replace(
        '  outcome: Add a greeting #',
        '  outcome: Say hello #',
      ),
    });
  });

  it('quotes an outcome that plain YAML would read as something else', () => {
    const written = withOutcome(TEXT, 'yes: really');

    expect(written.ok && written.text.split('\n')[4]).toBe(
      '  outcome: "yes: really" # what the run is for',
    );
  });

  it('replaces a quoted outcome', () => {
    const text = TEXT.replace('Add a greeting #', "'Add a greeting' #");

    expect(withOutcome(text, 'Say hello')).toEqual({
      ok: true,
      text: TEXT.replace('Add a greeting #', 'Say hello #'),
    });
  });

  it('refuses an outcome the contract does not take', () => {
    expect(withOutcome(TEXT, ' ')).toEqual({
      ok: false,
      reason: 'Say what the run must achieve.',
    });
    expect(withOutcome(TEXT, 'x'.repeat(OUTCOME_LONGEST + 1)).ok).toBe(false);
  });

  it('refuses an outcome written as a block, which it cannot keep byte for byte', () => {
    const text = TEXT.replace(
      '  outcome: Add a greeting # what the run is for',
      '  outcome: >-\n    Add a greeting',
    );

    expect(withOutcome(text, 'Say hello').ok).toBe(false);
    expect(outcomeLayoutBlocker(text)).toBe(
      'The outcome uses a layout the editor cannot keep byte for byte. Change it in the YAML tab.',
    );
    expect(outcomeLayoutBlocker(TEXT)).toBeUndefined();
  });
});

describe('outcomeError', () => {
  it('takes 1 to 300 characters that are not all blank', () => {
    expect(outcomeError('Say hi')).toBeUndefined();
    expect(outcomeError('x'.repeat(OUTCOME_LONGEST))).toBeUndefined();
    expect(outcomeError('x'.repeat(OUTCOME_LONGEST + 1))).toBe(
      'Use at most 300 characters.',
    );
    expect(outcomeError('')).toBe('Say what the run must achieve.');
  });

  it('takes one line only, as the contract does', () => {
    expect(outcomeError('Say hi\nand bye')).toBe(
      'Write the outcome on one line.',
    );
    expect(outcomeError('Say hi\r')).toBe('Write the outcome on one line.');
  });
});

describe('outcomeError, the blank ask', () => {
  it('counts the untouched blank ask as no outcome', () => {
    expect(outcomeError(BLANK_OUTCOME)).toBe(BLANK_OUTCOME);
  });

  it('refuses to write the blank ask as the outcome', () => {
    expect(withOutcome(TEXT, BLANK_OUTCOME)).toEqual({
      ok: false,
      reason: BLANK_OUTCOME,
    });
  });
});

describe('shownOutcome', () => {
  it('shows the blank starter ask as no outcome yet', () => {
    expect(shownOutcome(BLANK_OUTCOME)).toBe('');
  });

  it('shows every other outcome as it is', () => {
    expect(shownOutcome('Say what the run must achieve')).toBe(
      'Say what the run must achieve',
    );
  });
});
