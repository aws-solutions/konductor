// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { TrustHint } from '../api/types';
import { currentTrustHint, expectsTerminalQuestion } from './trust-hint';

const HASH = 'a'.repeat(64);
const HINT: TrustHint = { trusted: false, canAsk: true, hash: HASH };

describe('currentTrustHint', () => {
  it('gives the hint while the document has the hash it was read for', () => {
    expect(currentTrustHint({ hash: HASH, trust: HINT })).toBe(HINT);
  });

  it('gives nothing once a save has changed the hash', () => {
    expect(currentTrustHint({ hash: 'b'.repeat(64), trust: HINT })).toBe(
      undefined,
    );
  });

  it('gives nothing for a document the server sent no hint for', () => {
    expect(currentTrustHint({ hash: HASH })).toBe(undefined);
  });

  it('gives nothing for a document with no file, nor for no document', () => {
    expect(
      currentTrustHint({ hash: null, trust: { ...HINT, hash: null } }),
    ).toBe(undefined);
    expect(currentTrustHint(undefined)).toBe(undefined);
  });
});

describe('expectsTerminalQuestion', () => {
  it('is true only for a recipe that is not trusted and can be asked about', () => {
    expect(expectsTerminalQuestion(HINT)).toBe(true);
    expect(expectsTerminalQuestion({ ...HINT, canAsk: false })).toBe(false);
    expect(expectsTerminalQuestion({ ...HINT, trusted: true })).toBe(false);
    expect(
      expectsTerminalQuestion({ ...HINT, trusted: true, canAsk: true }),
    ).toBe(false);
  });

  it('is false when the page does not know', () => {
    expect(expectsTerminalQuestion(undefined)).toBe(false);
  });
});
