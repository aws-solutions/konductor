// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { DOCK_LINE_LIMIT, dockLines } from './console-dock';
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

describe('dockLines', () => {
  it.each([
    ['fewer lines than the limit', 3, 3, false],
    ['exactly the limit', DOCK_LINE_LIMIT, DOCK_LINE_LIMIT, false],
    ['more lines than the limit', DOCK_LINE_LIMIT + 5, DOCK_LINE_LIMIT, true],
    ['no line at all', 0, 0, false],
  ])('holds the last lines of a stage with %s', (_what, held, kept, cut) => {
    const { lines, dropped } = dockLines(stageOf(held));

    expect(lines).toHaveLength(kept);
    expect(dropped).toBe(cut);
    if (kept > 0) expect(lines.at(-1)?.n).toBe(held);
  });

  it('keeps the newest lines, oldest first', () => {
    const { lines } = dockLines(stageOf(5), 3);

    expect(lines.map((line) => line.text)).toEqual([
      'line 3',
      'line 4',
      'line 5',
    ]);
  });

  it('says lines are left out when the run-wide cap already dropped one', () => {
    expect(dockLines(stageOf(2, { dropped: true })).dropped).toBe(true);
  });

  it('holds nothing for a limit of none', () => {
    expect(dockLines(stageOf(3), 0)).toEqual({ lines: [], dropped: true });
  });
});
