// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { stubBuild, StubBuildError } from './build.ts';

describe('stubBuild', () => {
  it('is the slice of a release when STUB_BUILD is unset or empty', () => {
    expect(stubBuild({})).toBeUndefined();
    expect(stubBuild({ STUB_BUILD: '' })).toBeUndefined();
  });

  it.each(['4', '5', '3a'])('reads STUB_BUILD=%s', (value) => {
    expect(stubBuild({ STUB_BUILD: value })).toBe(value);
  });

  it.each(['x', '55', ' 5', 'toString', '__proto__', '6', '7', '14'])(
    'refuses STUB_BUILD=%s, and lists the slices',
    (value) => {
      expect(() => stubBuild({ STUB_BUILD: value })).toThrow(StubBuildError);
      expect(() => stubBuild({ STUB_BUILD: value })).toThrow(
        /use one of 1, 2, 3a, 3b, 4, 5, or unset/,
      );
    },
  );
});
