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
import { DATA_LABEL_REACH } from './DataLoopEdge';
import {
  FIT_PADDING,
  MINIMAP_GUTTER,
  MIN_ZOOM,
  READABLE_ZOOM,
  readableViewport,
  zoomToFit,
} from './view';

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

describe('where a Design drawing opens', () => {
  const pane = { width: 700, height: 700 };
  const topGap = (pane.height - pane.height / (1 + FIT_PADDING)) / 2;
  // The intent and eight stage cards, as an eight-stage recipe draws them.
  const tall = { x: -180, y: 0, width: 360, height: 1424 };

  it('fits a graph that reads at the readable zoom whole', () => {
    const short = { x: -180, y: 0, width: 360, height: 440 };

    expect(readableViewport(short, pane.width, pane.height)).toBeUndefined();
  });

  it('fits whole a graph that reads at 0.9, though the width holds zoom 1', () => {
    const middling = { x: -180, y: 0, width: 360, height: 696 };

    expect(readableViewport(middling, pane.width, pane.height)).toBeUndefined();
  });

  it('shows a tall graph from its top, fitted to the width', () => {
    const view = readableViewport(tall, pane.width, pane.height);

    expect(view?.zoom).toBe(1);
    expect(view?.y).toBeCloseTo(topGap);
    expect(view?.zoom).toBeGreaterThanOrEqual(READABLE_ZOOM);
  });

  it('leaves the map gutter and a label reach clear right of the cards', () => {
    const view = readableViewport(tall, pane.width, pane.height);
    const cardsRight =
      (tall.x + tall.width) * (view?.zoom ?? 0) + (view?.x ?? 0);

    expect(view?.zoom).toBe(1);
    expect(pane.width - cardsRight).toBeGreaterThanOrEqual(
      MINIMAP_GUTTER + DATA_LABEL_REACH,
    );
  });

  it('moves down as far as a picked card below the pane needs', () => {
    const last = { x: -150, y: 1316, width: 300, height: 108 };
    const view = readableViewport(tall, pane.width, pane.height, last);
    const bottom = (last.y + last.height) * (view?.zoom ?? 0) + (view?.y ?? 0);

    expect(bottom).toBeCloseTo(pane.height - topGap);
  });

  it('stays at the top for a picked card already in sight', () => {
    const first = { x: -150, y: 168, width: 300, height: 108 };

    expect(
      readableViewport(tall, pane.width, pane.height, first)?.y,
    ).toBeCloseTo(topGap);
  });

  it('fits whole a graph the width already holds smaller than readable', () => {
    expect(readableViewport(tall, 200, 4000)).toBeUndefined();
  });
});
