// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { localTimeText } from './local-time';

describe('localTimeText', () => {
  it('shows a time of the contract in the given time zone, named', () => {
    expect(
      localTimeText('2026-12-12T00:22:23Z', {
        locale: 'en-US',
        timeZone: 'America/New_York',
      }),
    ).toBe('Dec 11, 2026, 7:22:23 PM EST');
  });

  it('shows any other value as it is', () => {
    expect(localTimeText('yesterday')).toBe('yesterday');
  });
});
