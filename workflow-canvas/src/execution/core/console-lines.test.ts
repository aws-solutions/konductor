// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  consoleEmptyText,
  PANEL_LINE_LIMIT,
  panelLines,
} from './console-lines';
import type { FollowedStage } from './run-follow';

function stageOf(count: number, change: Partial<FollowedStage> = {}) {
  return {
    name: 'draft',
    status: 'running' as const,
    console: Array.from({ length: count }, (_, index) => ({
      n: index + 1,
      text: `line ${index + 1}`,
    })),
    dropped: false,
    ...change,
  };
}

describe('consoleEmptyText', () => {
  it.each([
    ['a stage that has not started', 'pending' as const, false, false],
    ['a stage at work', 'running' as const, false, false],
  ])(
    'says output may still come for %s',
    (_what, status, runFinished, dropped) => {
      expect(
        consoleEmptyText(stageOf(0, { status, dropped }), runFinished),
      ).toBe('No output yet.');
    },
  );

  it.each([
    ['the run has ended', 'running' as const, true, false],
    ['the stage has finished', 'passed' as const, false, false],
    ['a line was dropped', 'running' as const, false, true],
  ])(
    'says no live output is available once %s',
    (_what, status, runFinished, dropped) => {
      expect(
        consoleEmptyText(stageOf(0, { status, dropped }), runFinished),
      ).toBe('No live output is available.');
    },
  );
});

describe('panelLines', () => {
  it.each([
    ['fewer lines than the limit', 3, 3, false],
    ['exactly the limit', PANEL_LINE_LIMIT, PANEL_LINE_LIMIT, false],
    ['more lines than the limit', PANEL_LINE_LIMIT + 5, PANEL_LINE_LIMIT, true],
    ['no line at all', 0, 0, false],
  ])('holds the last lines of a stage with %s', (_what, held, kept, cut) => {
    const { lines, dropped } = panelLines(stageOf(held));

    expect(lines).toHaveLength(kept);
    expect(dropped).toBe(cut);
    if (kept > 0) expect(lines.at(-1)?.n).toBe(held);
  });

  it('keeps the newest lines, oldest first', () => {
    const { lines } = panelLines(stageOf(5), 3);

    expect(lines.map((line) => line.text)).toEqual([
      'line 3',
      'line 4',
      'line 5',
    ]);
  });

  it('says lines are left out when the run-wide cap already dropped one', () => {
    expect(panelLines(stageOf(2, { dropped: true })).dropped).toBe(true);
  });

  it('holds nothing for a limit of none', () => {
    expect(panelLines(stageOf(3), 0)).toEqual({ lines: [], dropped: true });
  });
});

describe('the result line in the output box', () => {
  const RESULT = 'KONDUCTOR_RESULT {"status": "success"}';
  const ended = (status: 'passed' | 'blocked', reason?: string) => ({
    name: 'draft',
    status,
    console: [
      { n: 1, text: 'Writing PLAN.md' },
      { n: 2, text: RESULT },
    ],
    dropped: false,
    ...(reason === undefined ? {} : { reason }),
  });

  it('is left out once the stage passed, with no gap said', () => {
    expect(panelLines(ended('passed'))).toEqual({
      lines: [{ n: 1, text: 'Writing PLAN.md' }],
      dropped: false,
    });
  });

  it.each(['RESULT_INVALID', 'RESULT_FAILURE'])(
    'is shown on a stage blocked for %s',
    (reason) => {
      expect(panelLines(ended('blocked', reason)).lines.at(-1)?.text).toBe(
        RESULT,
      );
    },
  );
});
