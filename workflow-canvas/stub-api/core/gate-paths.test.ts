// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { gatePathProblem, isRefusedCodePoint } from './gate-paths.ts';

describe('isRefusedCodePoint', () => {
  it.each([0x09, 0x0a, 0x200c, 0x200d, 0x41, 0xe9])('accepts U+%s', (cp) => {
    expect(isRefusedCodePoint(cp)).toBe(false);
  });

  it.each([0x00, 0x07, 0x0d, 0x7f, 0x9f, 0x200b, 0x202e, 0xfeff, 0xe0001])(
    'refuses U+%s',
    (cp) => {
      expect(isRefusedCodePoint(cp)).toBe(true);
    },
  );
});

describe('gatePathProblem', () => {
  it.each([
    'notes/answer.md',
    '.claude/notes.md',
    'x/.konductor/y.md',
    'src/.gitignore',
    '.kiro/settings/other.json',
  ])('accepts %s', (path) => {
    expect(gatePathProblem(path)).toBeUndefined();
  });

  it.each([
    ['sub/.Git/x', 'is inside a `.git` folder'],
    ['.Konductor/x.md', 'is inside the `.konductor` folder'],
    ['.MCP.json', 'is a tool configuration file'],
    ['.claude/hooks/x.sh', 'is a tool configuration file'],
    ['a\u200bb.md', 'holds a character that typed text cannot hold'],
  ])('refuses %s', (path, problem) => {
    expect(gatePathProblem(path)).toBe(problem);
  });
});
