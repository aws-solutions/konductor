// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';
import {
  entryOf,
  stringEntriesOf,
  stringsOf,
  writtenAs,
} from './source-readback';

const REFUSED = 'Change them in the YAML tab.';

const readValues = (value: unknown) => stringsOf(entryOf(value, 'values'));

it('keeps the text untouched when there is nothing to patch', () => {
  const text = 'values: [lint]\n';

  expect(writtenAs(text, [], ['lint'], readValues, REFUSED)).toEqual({
    ok: true,
    text,
  });
});

it('passes a patch whose values read back as asked', () => {
  const text = 'values: [lint]\n';
  const patch = { start: 9, end: 13, text: 'build' };

  expect(writtenAs(text, [patch], ['build'], readValues, REFUSED)).toEqual({
    ok: true,
    text: 'values: [build]\n',
  });
});

it('refuses a patch that reads back as two values', () => {
  const text = 'values: [lint]\n';
  const patch = { start: 9, end: 13, text: 'print(1, 2)' };

  expect(
    writtenAs(text, [patch], ['print(1, 2)'], readValues, REFUSED),
  ).toEqual({ ok: false, reason: REFUSED });
});

it('refuses a patch that leaves text the parser rejects', () => {
  const text = 'values: [lint]\n';
  const patch = { start: 13, end: 14, text: '' };

  expect(writtenAs(text, [patch], ['lint'], readValues, REFUSED)).toEqual({
    ok: false,
    reason: REFUSED,
  });
});

it('refuses a patch whose values it cannot find at all', () => {
  const text = 'values: [lint]\n';
  const patch = { start: 0, end: 6, text: 'others' };

  expect(writtenAs(text, [patch], ['lint'], readValues, REFUSED)).toEqual({
    ok: false,
    reason: REFUSED,
  });
});

it.each([
  ['a list of strings', ['a', 'b'], ['a', 'b']],
  ['a list holding a number', [1], undefined],
  ['a map', { a: 'b' }, undefined],
])('reads %s as strings', (_, value, expected) => {
  expect(stringsOf(value)).toEqual(expected);
});

it.each([
  ['a record of strings', { r: 'x.md' }, [['r', 'x.md']]],
  ['no key at all', undefined, []],
  ['an empty record', {}, []],
  ['a record holding a list', { r: ['x'] }, undefined],
  ['a list', ['x'], undefined],
])('reads %s as string entries in file order', (_, value, expected) => {
  expect(stringEntriesOf(value)).toEqual(expected);
});

it.each([
  ['a record', { k: 'v' }, 'v'],
  ['a list', ['v'], undefined],
  ['nothing', undefined, undefined],
])('takes an entry out of %s', (_, holder, expected) => {
  expect(entryOf(holder, 'k')).toEqual(expected);
});
