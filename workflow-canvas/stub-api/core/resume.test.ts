// SPDX-License-Identifier: Apache-2.0
/**
 * The refusals of the stub's `resumeRun` that the HTTP tests do not reach: a
 * run that kept no workflow or no params, an active run and a missing
 * harness. The stubs here share one run simulator, so a run halted by one
 * stub can be resumed by another, which kept no params for it.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { countingSuffix, FakeClock } from '../test-support/fake-clock.ts';
import { ApiError } from './errors.ts';
import { DEFAULT_STAGE_MS, RunSimulator } from './runs.ts';
import type { Behavior } from './sample.ts';
import { WorkflowStore } from './store.ts';
import { WorkflowApi } from './workflow-api.ts';

const HELLO = `format: konductor/1
name: hello
version: 0.1.0
intent:
  outcome: Say hello
stages:
  - name: write
    agent: k-developer
  - name: review
    agent: k-quality-assurance
`;

const BLOCKS: Behavior = { blocks: { stage: 1, reason: 'RESULT_FAILURE' } };

let clock: FakeClock;
let runs: RunSimulator;

beforeEach(() => {
  clock = new FakeClock();
  runs = new RunSimulator({ clock, suffix: countingSuffix() });
});

function api(behavior: Behavior = {}): WorkflowApi {
  return new WorkflowApi({
    root: 'hello',
    store: new WorkflowStore({ hello: HELLO }),
    runs,
    behavior,
  });
}

function halted(): string {
  const { run_id: runId } = api(BLOCKS).startRun('hello', {
    goal: 'Say hello',
  });
  clock.advance(4 * DEFAULT_STAGE_MS);
  expect(runs.get(runId)?.status).toBe('halted');
  return runId;
}

function refusal(call: () => unknown): { code: string; reason?: unknown } {
  try {
    call();
  } catch (error) {
    if (error instanceof ApiError) {
      return { code: error.code, reason: error.extra['reason'] };
    }
    throw error;
  }
  throw new Error('the call was not refused');
}

describe('resumeRun on the stub', () => {
  it('refuses a run that kept no copy of its workflow with workflow_not_kept', () => {
    const runId = runs.start('hello', ['write', 'review'], 'Say hello', {
      block: { at: 1, reason: 'RESULT_FAILURE' },
    });
    clock.advance(4 * DEFAULT_STAGE_MS);
    expect(refusal(() => api().resumeRun(runId, undefined))).toEqual({
      code: 'cannot_resume',
      reason: 'workflow_not_kept',
    });
  });

  it('refuses a run whose params this server did not keep with params_not_kept', () => {
    const runId = halted();
    expect(refusal(() => api().resumeRun(runId, undefined))).toEqual({
      code: 'cannot_resume',
      reason: 'params_not_kept',
    });
  });

  it('refuses while another run is active, before a missing harness, as a start does', () => {
    // The stub reads these two on each call, so the stub that halted the run, which kept its params, can turn them on.
    const behavior: Behavior = { ...BLOCKS };
    const stub = api(behavior);
    const { run_id: runId } = stub.startRun('hello', { goal: 'Say hello' });
    clock.advance(4 * DEFAULT_STAGE_MS);
    behavior.harnessUnavailable = true;
    expect(refusal(() => stub.resumeRun(runId, undefined)).code).toBe(
      'harness_unavailable',
    );
    behavior.busy = true;
    expect(refusal(() => stub.resumeRun(runId, undefined)).code).toBe(
      'already_running',
    );
  });
});
