// SPDX-License-Identifier: Apache-2.0
/** Checks that the stub serves the outputs of a stage with the cap of the real server. */
import { beforeEach, describe, expect, it } from 'vitest';
import { schemaOf } from '../test-support/contract.ts';
import { countingSuffix, FakeClock } from '../test-support/fake-clock.ts';
import { MAX_SERVED_OUTPUTS, MAX_SERVED_PATH_BYTES } from './contract.ts';
import { RunSimulator } from './runs.ts';
import { servedOutputs } from './served-outputs.ts';

const STAGE_MS = 1000;
let clock: FakeClock;
let runs: RunSimulator;

beforeEach(() => {
  clock = new FakeClock();
  runs = new RunSimulator({
    clock,
    suffix: countingSuffix(),
    stageMs: STAGE_MS,
  });
});

const names = (count: number) =>
  Array.from({ length: count }, (_, n) => `f${n}.md`);

describe('the outputs the stub serves', () => {
  it('are at most 256 paths, the first ones', () => {
    expect(MAX_SERVED_OUTPUTS).toBe(256);
    const served = servedOutputs(names(300));
    expect(served).toHaveLength(256);
    expect(served[0]).toBe('f0.md');
    expect(served[255]).toBe('f255.md');
  });

  it('leave out a path of more than 1024 bytes and keep its neighbours', () => {
    expect(MAX_SERVED_PATH_BYTES).toBe(1024);
    const exact = 'y'.repeat(1024);
    expect(servedOutputs(['a.md', 'x'.repeat(1025), exact, 'b.md'])).toEqual([
      'a.md',
      exact,
      'b.md',
    ]);
    // A path counts in bytes: 513 two-byte characters are 1026 bytes.
    expect(servedOutputs(['é'.repeat(513), 'a.md'])).toEqual(['a.md']);
  });

  it('are capped in the state of a run and in its passed event', () => {
    const plan = {
      outputs: { draft: ['first.md', 'x'.repeat(2000), ...names(300)] },
    };
    const runId = runs.start('hello', ['draft'], 'Say hello', plan);
    clock.advance(STAGE_MS);
    const stage = runs.get(runId)!.stages['draft']!;
    expect(stage.outputs).toHaveLength(256);
    expect(stage.outputs[1]).toBe('f0.md');
    const passed = runs
      .events(runId)!
      .events.find((e) => e.type === 'stage_state' && e.status === 'passed');
    expect(passed && 'outputs' in passed ? passed.outputs : []).toEqual(
      stage.outputs,
    );
  });

  it('keep the numbers of the contract', () => {
    const outputs = schemaOf('StageOutputs');
    expect(outputs['maxItems']).toBe(MAX_SERVED_OUTPUTS);
    expect((outputs['items'] as { maxLength?: number }).maxLength).toBe(
      MAX_SERVED_PATH_BYTES,
    );
  });
});
