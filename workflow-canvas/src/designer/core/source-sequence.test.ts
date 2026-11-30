// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';
import {
  scalarSequencePatches,
  scalarSequenceSource,
  type ScalarSequenceSource,
} from './source-sequence';
import {
  applyPatches,
  isMap,
  parseDocument,
  uniquePair,
  type Pair,
} from './yaml-source';

function pairOf(text: string, key = 'values'): Pair {
  const document = parseDocument(text);
  if (!isMap(document.contents)) throw new Error('Expected a map.');
  const pair = uniquePair(document.contents, key);
  if (!pair || pair === 'duplicate') throw new Error(`Expected ${key}.`);
  return pair;
}

function written(text: string, values: readonly string[]): string {
  const source = scalarSequenceSource(text, pairOf(text));
  if (!source) throw new Error('Expected a scalar sequence.');
  const changed = scalarSequencePatches(text, source, values);
  expect(changed.structuralComment).toBeUndefined();
  return applyPatches(text, changed.patches ?? []);
}

it('reads scalar sequence source and patches one flow item', () => {
  expect(written('values: [old, keep]', ['new', 'keep'])).toBe(
    'values: [new, keep]',
  );
});

it.each([
  ['indented', 'values:\n  - old\n', 'values: []\n'],
  ['compact', 'values:\n- old\n', 'values: []\n'],
  ['CRLF', 'values:\r\n  - old\r\n', 'values: []\r\n'],
  ['BOM', '\uFEFFvalues:\n  - old\n', '\uFEFFvalues: []\n'],
  ['no final newline', 'values:\n  - old', 'values: []'],
  ['quoted key', '"values":\n  - old\n', '"values": []\n'],
  ['two items', 'values:\n  - old\n  - gone\n', 'values: []\n'],
])('clears a block sequence onto the key line (%s)', (_, text, expected) => {
  const cleared = written(text, []);

  expect(cleared).toBe(expected);
  const document = parseDocument(cleared);
  expect(document.errors).toEqual([]);
  expect(document.toJS().values).toEqual([]);
});

it('clears a flow sequence between its brackets', () => {
  expect(written('values: [old, gone]', [])).toBe('values: []');
});

it('keeps the key that follows a cleared compact sequence', () => {
  const text = 'intent:\n  done_when:\n  - old\n  outcome: Ship\n';
  const parent = pairOf(text, 'intent');
  if (!isMap(parent.value)) throw new Error('Expected an intent map.');
  const pair = uniquePair(parent.value, 'done_when');
  if (!pair || pair === 'duplicate') throw new Error('Expected done_when.');
  const source = scalarSequenceSource(text, pair);
  if (!source) throw new Error('Expected a scalar sequence.');

  const cleared = applyPatches(
    text,
    scalarSequencePatches(text, source, []).patches ?? [],
  );

  expect(cleared).toBe('intent:\n  done_when: []\n  outcome: Ship\n');
  expect(parseDocument(cleared).toJS()).toEqual({
    intent: { done_when: [], outcome: 'Ship' },
  });
});

it.each([
  ['a comma', 'print(1, 2)', '"print(1, 2)"'],
  ['a colon', 'a: b', '"a: b"'],
  ['a bracket', '[x]', '"[x]"'],
  ['a comment mark', 'x #y', '"x #y"'],
])('quotes a flow item holding %s', (_, value, expected) => {
  expect(written('values: [old]', [value])).toBe(`values: [${expected}]`);
  expect(
    parseDocument(written('values: [old]', [value])).toJS().values,
  ).toEqual([value]);
});

it('leaves a comma plain in a block item, where it cannot split', () => {
  expect(written('values:\n  - old\n', ['print(1, 2)'])).toBe(
    'values:\n  - print(1, 2)\n',
  );
});

it('adds one block item with the source EOL and indent', () => {
  const text = 'values:\r\n  - old\r\n';
  const start = text.indexOf('old');
  const source: ScalarSequenceSource = {
    flow: false,
    close: text.length,
    keyEnd: 'values'.length,
    indent: '  ',
    items: [{ text: 'old', range: [start, start + 3] }],
    hasComments: false,
  };

  const changed = scalarSequencePatches(text, source, ['old', 'new']);

  expect(applyPatches(text, changed.patches ?? [])).toBe(
    'values:\r\n  - old\r\n  - new\r\n',
  );
});

it('reports a structural comment instead of moving it', () => {
  const source: ScalarSequenceSource = {
    flow: true,
    close: 4,
    keyEnd: 0,
    indent: '',
    items: [{ text: 'old', range: [1, 4] }],
    hasComments: true,
  };
  expect(scalarSequencePatches('[old]', source, ['old', 'new'])).toEqual({
    structuralComment: true,
  });
});

it.each([
  ['on the key line', 'values: # why\n  - old\n'],
  ['on its own line', 'values:\n  # why\n  - old\n'],
])('refuses to clear a sequence with a comment %s', (_, text) => {
  const source = scalarSequenceSource(text, pairOf(text));
  if (!source) throw new Error('Expected a scalar sequence.');

  expect(scalarSequencePatches(text, source, [])).toEqual({
    structuralComment: true,
  });
});
