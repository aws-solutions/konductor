// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { buildGraph } from './build-graph';

const spec = (
  stages: { name: string; on_fail?: string; max_iterations?: number }[],
) => ({
  name: 'loop',
  intent: { outcome: 'Get it through review.' },
  stages: stages.map((stage) => ({ agent: 'k-developer', ...stage })),
});

const backEdges = (graph: ReturnType<typeof buildGraph>) =>
  graph.edges.filter((edge) => edge.type === 'back-loop');

describe('the back edge of a loop', () => {
  it('runs from the tail to the entry, labelled with its passes', () => {
    const graph = buildGraph(
      spec([
        { name: 'write' },
        { name: 'review', on_fail: 'write', max_iterations: 4 },
      ]),
      'fake',
    );
    expect(backEdges(graph)).toEqual([
      expect.objectContaining({
        source: 'stage-review',
        target: 'stage-write',
        label: 'up to 4 passes',
        ariaLabel: 'Loop from stage review back to stage write, up to 4 passes',
      }),
    ]);
  });

  it('is a loop on the stage when the entry is the tail, with 3 passes by default', () => {
    const graph = buildGraph(spec([{ name: 'fix', on_fail: 'fix' }]), 'fake');
    expect(backEdges(graph)).toEqual([
      expect.objectContaining({
        source: 'stage-fix',
        target: 'stage-fix',
        label: 'up to 3 passes',
      }),
    ]);
  });

  it('is not drawn for an entry that is later or unknown', () => {
    const graph = buildGraph(
      spec([
        { name: 'a', on_fail: 'b' },
        { name: 'b', on_fail: 'x' },
      ]),
      'fake',
    );
    expect(backEdges(graph)).toEqual([]);
  });
});
