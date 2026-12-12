// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { NAME_RULE, nameErrorOf } from './name-rule';

describe('nameErrorOf', () => {
  it('passes a name that fits the rule', () => {
    expect(nameErrorOf('test-run', 'Empty.')).toBeUndefined();
  });

  it('says the empty words for no name', () => {
    expect(nameErrorOf('', 'Empty.')).toBe('Empty.');
  });

  it('gives the lowercase name when only capitals break the rule', () => {
    expect(nameErrorOf('Test-Run', 'Empty.')).toBe('Use lowercase: test-run');
  });

  it('gives the whole rule when lowercase alone would not fix the name', () => {
    expect(nameErrorOf('Test Run', 'Empty.')).toBe(NAME_RULE);
    expect(nameErrorOf('-run', 'Empty.')).toBe(NAME_RULE);
  });
});
