// SPDX-License-Identifier: Apache-2.0
/**
 * The `blocks` behavior names a stage that is not a loop tail. On a tail the
 * real server repeats a reason that repeats, which the stub does not play, so
 * the stub refuses the case and the suites of the two cannot differ on it.
 */
import { describe, expect, it } from 'vitest';
import { countingSuffix, FakeClock } from '../test-support/fake-clock.ts';
import { RunSimulator } from './runs.ts';
import type { Behavior } from './sample.ts';
import { WorkflowStore } from './store.ts';
import { WorkflowApi } from './workflow-api.ts';

const LOOP = `format: konductor/1
name: loop
version: 0.1.0
intent:
  outcome: Write and review.
stages:
  - name: draft
    agent: k-developer
  - name: review
    agent: k-quality-assurance
    on_fail: draft
`;

function api(behavior: Behavior): WorkflowApi {
  return new WorkflowApi({
    root: 'loop',
    store: new WorkflowStore({ loop: LOOP }),
    runs: new RunSimulator({
      clock: new FakeClock(),
      suffix: countingSuffix(),
    }),
    behavior,
    build: '4',
  });
}

describe('blocks in a workflow with a loop', () => {
  it('is refused on the tail, also when the place is past the end', () => {
    for (const stage of [1, 5]) {
      expect(() =>
        api({ blocks: { stage, reason: 'RESULT_FAILURE' } }).startRun('loop', {
          goal: 'Write it',
        }),
      ).toThrow(/loop tail/);
    }
  });

  it('refuses an unwritten output on the tail', () => {
    const text = LOOP.replace(
      '    on_fail: draft\n',
      '    on_fail: draft\n    outputs: { review: REVIEW.md }\n',
    );
    const withOutput = new WorkflowApi({
      root: 'loop',
      store: new WorkflowStore({ loop: text }),
      runs: new RunSimulator({
        clock: new FakeClock(),
        suffix: countingSuffix(),
      }),
      behavior: { unwrittenOutput: { stage: 'review', output: 'review' } },
      build: '4',
    });
    expect(() => withOutput.startRun('loop', { goal: 'Write it' })).toThrow(
      /loop tail/,
    );
  });

  it('still blocks a stage that is not a tail', () => {
    const started = api({
      blocks: { stage: 0, reason: 'RESULT_FAILURE' },
    }).startRun('loop', { goal: 'Write it' });
    expect(started.run_id).toBeTruthy();
  });
});
