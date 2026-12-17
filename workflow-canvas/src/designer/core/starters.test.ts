// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { STARTERS, starterOf, starterText } from './starters';

// Names the contract's name rule allows and YAML does not read as strings.
// Each one has to reach the server as the string it was typed as, or the
// create is refused with 422 for a `name` of the wrong type.
const NOT_STRINGS = ['123', '1e3', '0x1f', 'true', 'null'];

const nameIn = (text: string, version: '1.1' | '1.2') =>
  (parse(text, { version }) as { name: unknown }).name;

describe('the name a starter writes', () => {
  describe.each(STARTERS.map((starter) => [starter.id, starter] as const))(
    'the %s starter',
    (_id, starter) => {
      it.each(NOT_STRINGS)('reads back as the string %j', (name) => {
        const text = starterText(starter, { name, outcome: 'Do the work' });

        expect(nameIn(text, '1.2')).toBe(name);
        expect(nameIn(text, '1.1')).toBe(name);
      });

      it('leaves an ordinary name unquoted', () => {
        const text = starterText(starter, {
          name: 'review-this-change',
          outcome: 'Do the work',
        });

        expect(text).toContain('\nname: review-this-change\n');
      });
    },
  );

  it('writes the name a starter looked up by id was asked for', () => {
    const text = starterText(starterOf('blank'), {
      name: 'true',
      outcome: 'Do the work',
    });

    expect(nameIn(text, '1.2')).toBe('true');
  });
});
