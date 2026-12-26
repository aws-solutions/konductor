// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { stubBuild, StubBuildError } from './build.ts';

describe('stubBuild', () => {
  it('is the slice of a release when STUB_BUILD is unset or empty', () => {
    expect(stubBuild({})).toBeUndefined();
    expect(stubBuild({ STUB_BUILD: '' })).toBeUndefined();
  });

  it('reads STUB_BUILD=7', () => {
    expect(stubBuild({ STUB_BUILD: '7' })).toBe('7');
  });

  it.each(['x', '5', '6', ' 7', '77', 'toString', '__proto__', '14'])(
    'refuses STUB_BUILD=%s, and says what it takes',
    (value) => {
      expect(() => stubBuild({ STUB_BUILD: value })).toThrow(StubBuildError);
      expect(() => stubBuild({ STUB_BUILD: value })).toThrow(
        /use 7, or unset it for the slice of a release/,
      );
    },
  );
});
