// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { StubWithoutError, withoutCapabilities } from './capabilities.ts';

describe('withoutCapabilities', () => {
  it('takes out nothing when the variable is unset or empty', () => {
    expect(withoutCapabilities({})).toEqual([]);
    expect(withoutCapabilities({ STUB_WITHOUT: '' })).toEqual([]);
  });

  it('reads a comma separated list, trimming the spaces around each name', () => {
    expect(
      withoutCapabilities({ STUB_WITHOUT: 'listLibrary, createWorkflow' }),
    ).toEqual(['listLibrary', 'createWorkflow']);
  });

  it.each([',', 'list library', 'listLibrary,get-library'])(
    'refuses %j, which is not a list of operationIds',
    (value) => {
      expect(() => withoutCapabilities({ STUB_WITHOUT: value })).toThrow(
        StubWithoutError,
      );
    },
  );

  it('says what to use instead', () => {
    expect(() => withoutCapabilities({ STUB_WITHOUT: 'list library' })).toThrow(
      /comma separated list of operationIds/,
    );
  });
});
