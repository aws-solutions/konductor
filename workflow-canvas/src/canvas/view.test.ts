// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  buildGraph,
  MAX_LAYOUT_STAGES,
  tallestGraphHeight,
  type StageRunCard,
  type StageSpec,
} from '../graph';
import { MAX_STAGES } from '../designer/core';
import { MIN_ZOOM, zoomToFit } from './view';

const RUN_CARD: StageRunCard = {
  state: 'pending',
  word: 'Queued',
  done: 0,
  lines: [],
  emptyNote: 'No output yet',
};

function stagesOf(count: number, withRun: boolean): StageSpec[] {
  return Array.from({ length: count }, (_, index) => ({
    name: `stage-${index}`,
    agent: 'k-developer',
    ...(withRun ? { run: RUN_CARD } : {}),
  }));
}

function graphHeightOf(withRun: boolean): number {
  const { nodes } = buildGraph(
    {
      name: 'long',
      intent: { outcome: 'Do it' },
      // A drawing that follows a run keeps the room its run state needs on
      // every card, which is what makes those cards the tallest there are.
      ...(withRun ? { runMode: true } : {}),
      stages: stagesOf(MAX_LAYOUT_STAGES, withRun),
    },
    'kiro-cli',
  );
  const last = nodes[nodes.length - 1];
  return (last?.position.y ?? 0) + (last?.height ?? 0);
}

describe('the canvas view', () => {
  it.each([
    ['Design cards', false],
    ['run cards', true],
  ])(
    'can zoom out far enough to fit a workflow of the most stages in %s',
    (_what, withRun) => {
      expect(zoomToFit(graphHeightOf(withRun))).toBeGreaterThanOrEqual(
        MIN_ZOOM,
      );
    },
  );

  it('takes its floor from the tallest graph the contract allows', () => {
    expect(tallestGraphHeight()).toBe(graphHeightOf(true));
    expect(tallestGraphHeight()).toBeGreaterThan(graphHeightOf(false));
  });

  it('keeps the layout limit and the editor limit at one number', () => {
    expect(MAX_LAYOUT_STAGES).toBe(MAX_STAGES);
  });
});
