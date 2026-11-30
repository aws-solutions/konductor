// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  applyPatches,
  insertMapPair,
  isMap,
  isSeq,
  parseDocument,
  uniquePair,
  valueEnd,
  type YAMLMap,
} from './yaml-source';

function mapOf(text: string, key: string): YAMLMap {
  const document = parseDocument(text);
  if (!isMap(document.contents)) throw new Error('Expected a root map.');
  const pair = uniquePair(document.contents, key);
  if (!pair || pair === 'duplicate' || !isMap(pair.value)) {
    throw new Error(`Expected a ${key} map.`);
  }
  return pair.value;
}

function stageOf(text: string, index: number): YAMLMap {
  const document = parseDocument(text);
  if (!isMap(document.contents)) throw new Error('Expected a root map.');
  const pair = uniquePair(document.contents, 'stages');
  if (!pair || pair === 'duplicate' || !isSeq(pair.value)) {
    throw new Error('Expected a stages sequence.');
  }
  const stage = pair.value.items[index];
  if (!isMap(stage)) throw new Error(`Expected a stage at ${index}.`);
  return stage;
}

function inserted(
  text: string,
  map: YAMLMap,
  key: string,
  value: string,
): string {
  const patch = insertMapPair(text, map, key, value);
  expect(patch).toBeDefined();
  return applyPatches(text, patch ? [patch] : []);
}

it('inserts after an inline comment without a final newline', () => {
  const text = `intent:\n  outcome: Ship it. # keep with outcome`;
  expect(inserted(text, mapOf(text, 'intent'), 'accept', '[check]')).toBe(
    `${text}\n  accept: [check]`,
  );
});

describe('a map whose last value is a block scalar', () => {
  it.each([
    ['literal', '|'],
    ['folded', '>-'],
  ])('inserts on its own line after a %s block', (_, header) => {
    const text = `stages:\n  - name: plan\n    prompt: ${header}\n      Write a plan.\n  - name: implement\n    agent: k-developer\n`;

    const written = inserted(text, stageOf(text, 0), 'outputs', '{plan: P.md}');

    expect(written).toBe(
      `stages:\n  - name: plan\n    prompt: ${header}\n      Write a plan.\n    outputs: {plan: P.md}\n  - name: implement\n    agent: k-developer\n`,
    );
    const document = parseDocument(written);
    expect(document.errors).toEqual([]);
    expect(document.toJS().stages[0].outputs).toEqual({ plan: 'P.md' });
  });

  it.each([
    ['LF', '\n'],
    ['CRLF', '\r\n'],
  ])('keeps the %s line endings of the file', (_, eol) => {
    const lines = ['stages:', '  - name: plan', '    prompt: |', '      Go.'];
    const text = `${lines.join(eol)}${eol}`;

    expect(inserted(text, stageOf(text, 0), 'agent', 'k-architect')).toBe(
      `${[...lines, '    agent: k-architect'].join(eol)}${eol}`,
    );
  });

  it('adds no line break when the block ends the file without one', () => {
    const text = 'stages:\n  - name: plan\n    prompt: text';

    expect(inserted(text, stageOf(text, 0), 'agent', 'k-architect')).toBe(
      `${text}\n    agent: k-architect`,
    );
  });
});

describe('a flow map whose last value is a flow collection', () => {
  it.each([
    ['map', '{name: a, agent: k-developer, outputs: {r: x.md}}', 'done_when'],
    ['sequence', '{name: a, agent: k-developer, done_when: [lint]}', 'outputs'],
  ])('inserts after the closing bracket of a flow %s', (_, stage, key) => {
    const text = `stages:\n  - ${stage}\n`;
    const value = key === 'outputs' ? '{r: x.md}' : '[check]';

    const written = inserted(text, stageOf(text, 0), key, value);

    expect(written).toBe(
      `stages:\n  - ${stage.slice(0, -1)}, ${key}: ${value}}\n`,
    );
    const document = parseDocument(written);
    expect(document.errors).toEqual([]);
    expect(document.toJS().stages[0][key]).toEqual(
      key === 'outputs' ? { r: 'x.md' } : ['check'],
    );
  });
});

describe('valueEnd', () => {
  it.each([
    ['a flow map', 'k: {r: x.md}', '}'],
    ['a flow sequence', 'k: [lint]', ']'],
    ['a scalar', 'k: plain', 'n'],
  ])('ends %s after its own last byte', (_, text, last) => {
    const document = parseDocument(text);
    if (!isMap(document.contents)) throw new Error('Expected a root map.');
    const pair = uniquePair(document.contents, 'k');
    if (!pair || pair === 'duplicate') throw new Error('Expected k.');

    expect(text[valueEnd(pair.value) - 1]).toBe(last);
  });
});
