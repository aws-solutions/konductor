// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { WorkflowView } from '../../api/types';
import { stageLoopPasses } from './stage-panel';

const range = { line: 1, end_line: 1 };
const view = (
  stages: Partial<WorkflowView['stages'][number]>[],
): WorkflowView => ({
  name: 'loop',
  intent: { outcome: 'Get it through review.' },
  stages: stages.map((stage, index) => ({
    name: `s${index}`,
    kind: 'agent',
    agent: 'k-developer',
    range,
    ...stage,
  })),
});

describe('the passes of the loop that holds a stage', () => {
  it('reads the max_iterations of the tail for each stage of the body, and none outside it', () => {
    const looping = view([{}, {}, { on_fail: 's1', max_iterations: 4 }, {}]);
    expect(stageLoopPasses(looping, 's0')).toBeUndefined();
    expect(stageLoopPasses(looping, 's1')).toBe(4);
    expect(stageLoopPasses(looping, 's2')).toBe(4);
    expect(stageLoopPasses(looping, 's3')).toBeUndefined();
  });

  it('takes 3 when the file sets no max_iterations', () => {
    expect(stageLoopPasses(view([{ on_fail: 's0' }]), 's0')).toBe(3);
  });
});
