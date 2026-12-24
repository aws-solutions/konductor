// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { loopEditBlocker, withLoops } from './loop-text';

const TEXT = `format: konductor/1
name: hello
version: 0.1.0
intent:
  outcome: Get it through review.
stages:
  - name: write # the first draft
    agent: k-developer
  - name: review
    agent: k-quality-assurance
    prompt: |
      Review it.

  # the last stage
  - name: report
    agent: k-developer
`;

const written = (
  requests: Parameters<typeof withLoops>[1],
  text = TEXT,
): string => {
  const result = withLoops(text, requests);
  if (!result.ok) throw new Error(result.reason);
  return result.text;
};

describe('the loop keys a save writes', () => {
  it('adds the keys after the last key of the stage, in order, and keeps every other byte', () => {
    const text = written([
      { values: {}, before: {} },
      {
        values: {
          on_fail: 'write',
          max_iterations: 4,
          on_exhausted: 'continue',
        },
        before: {},
      },
      { values: {}, before: {} },
    ]);
    expect(text).toBe(
      TEXT.replace(
        '      Review it.\n',
        '      Review it.\n    on_fail: write\n    max_iterations: 4\n    on_exhausted: continue\n',
      ),
    );
  });

  it('changes a value in place and takes a cleared key out with its line', () => {
    const looped = TEXT.replace(
      '    agent: k-quality-assurance\n',
      "    agent: k-quality-assurance\n    on_fail: 'write'\n    max_iterations: 4\n",
    );
    const text = written(
      [
        { values: {}, before: {} },
        {
          values: { on_fail: 'write' },
          before: { on_fail: 'write', max_iterations: 4 },
        },
        { values: {}, before: {} },
      ],
      looped,
    );
    // The entry keeps its quotes, since it did not change.
    expect(text).toBe(looped.replace('    max_iterations: 4\n', ''));
    const cleared = written(
      [
        { values: {}, before: {} },
        { values: {}, before: { on_fail: 'write', max_iterations: 4 } },
        { values: {}, before: {} },
      ],
      looped,
    );
    expect(cleared).toBe(TEXT);
  });

  it('refuses a key with a comment, and a stage in braces that would lose a key', () => {
    const commented = TEXT.replace(
      '    agent: k-quality-assurance\n',
      '    agent: k-quality-assurance\n    on_fail: write # back to the draft\n',
    );
    expect(loopEditBlocker(commented, 1)).toMatch(/comment/);
    const braces = TEXT.replace(
      '  - name: report\n    agent: k-developer\n',
      '  - {name: report, agent: k-developer, on_fail: report}\n',
    );
    const result = withLoops(braces, [
      { values: {}, before: {} },
      { values: {}, before: {} },
      { values: {}, before: { on_fail: 'report' } },
    ]);
    expect(result.ok).toBe(false);
    expect(loopEditBlocker(TEXT, 1)).toBeUndefined();
  });

  it('turns the controls off for a max_iterations the check refuses, which the view leaves out', () => {
    const at = (value: string) =>
      TEXT.replace(
        '    agent: k-quality-assurance\n',
        `    agent: k-quality-assurance\n    on_fail: write\n    max_iterations: ${value}\n`,
      );
    for (const value of ['50', '1', '2.5', 'three']) {
      expect(loopEditBlocker(at(value), 1), value).toMatch(/2 to 20/);
    }
    for (const value of ['2', '20']) {
      expect(loopEditBlocker(at(value), 1), value).toBeUndefined();
    }
  });

  it('takes out every loop key with on_fail, one the view left out included', () => {
    const bad = TEXT.replace(
      '    agent: k-quality-assurance\n',
      '    agent: k-quality-assurance\n    on_fail: write\n    max_iterations: 25\n',
    );
    const cleared = written(
      [
        { values: {}, before: {} },
        { values: {}, before: { on_fail: 'write' } },
        { values: {}, before: {} },
      ],
      bad,
    );
    expect(cleared).toBe(TEXT);
    const changed = written(
      [
        { values: {}, before: {} },
        {
          values: { on_fail: 'write', on_exhausted: 'continue' },
          before: { on_fail: 'write' },
        },
        { values: {}, before: {} },
      ],
      bad,
    );
    expect(changed).toContain('    max_iterations: 25\n');
    expect(changed).toContain('    on_exhausted: continue\n');
  });

  it('refuses a max_iterations that is no whole number', () => {
    const result = withLoops(TEXT, [
      { values: {}, before: {} },
      { values: { on_fail: 'write', max_iterations: 2.5 }, before: {} },
      { values: {}, before: {} },
    ]);
    expect(result).toEqual({
      ok: false,
      reason: '`max_iterations` must be a whole number.',
    });
  });
});
