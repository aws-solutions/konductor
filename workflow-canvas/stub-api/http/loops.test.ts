// SPDX-License-Identifier: Apache-2.0
/**
 * A loop over HTTP: its keys in a check, and a run that repeats, as getRun,
 * getRunEvents and getStageOutput give it. The keys are read only at slice 4,
 * so the cases run only when `KONDUCTOR_BUILD_SLICE` is `4`, and against the
 * real server only with a binary built with `preview-slice-4`.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_STAGE_MS } from '../core/runs.ts';
import type { Run, RunEvent } from '../core/model.ts';
import { expectContract, expectError } from '../test-support/contract.ts';
import { testBuild, useStub, type TestStub } from '../test-support/harness.ts';

const LOOP = `format: konductor/1
name: loop
version: 0.1.0
intent:
  outcome: Write a feature and get it through review.
stages:
  - name: draft
    agent: k-developer
  - name: review
    agent: k-quality-assurance
    on_fail: draft
    max_iterations: 3
  - name: wrap-up
    agent: k-developer
`;

const OPTIONS = { files: { loop: LOOP }, root: 'loop' };
const GOAL = { params: { goal: 'Write the feature' } };
const OUTPUT = '/api/runs/{id}/stages/{stage}/output';

// Starts a run and moves time past every session the loop can start.
async function finishedRun(
  stub: TestStub,
): Promise<{ runId: string; run: Run }> {
  const started = await stub.client.post('/api/run', GOAL);
  expect(started.status).toBe(202);
  const runId = (started.body as { run_id: string }).run_id;
  stub.clock.advance(9 * DEFAULT_STAGE_MS);
  const reply = await stub.client.get(`/api/runs/${runId}`);
  expectContract(reply, 'GET', '/api/runs/{id}');
  return { runId, run: (reply.body as { run: Run }).run };
}

describe.skipIf(testBuild() !== '4')('a loop at slice 4', () => {
  describe('in a check', () => {
    const stub = useStub(OPTIONS);

    it('has the keys the file writes in its view', async () => {
      const reply = await stub().client.post('/api/validate', { text: LOOP });
      expectContract(reply, 'POST', '/api/validate');
      const body = reply.body as { errors: number; view: { stages: object[] } };
      expect(body.errors).toBe(0);
      expect(body.view.stages[1]).toMatchObject({
        on_fail: 'draft',
        max_iterations: 3,
      });
      expect(body.view.stages[1]).not.toHaveProperty('on_exhausted');
    });
  });

  describe('in a run whose review fails once', () => {
    const stub = useStub({
      ...OPTIONS,
      behavior: { loopFails: { stage: 1, times: 1 } },
    });

    it('passes on the second pass and keeps the first in passes', async () => {
      const { run } = await finishedRun(stub());
      expect(run.status).toBe('passed');
      expect(run.stages['review']).toMatchObject({
        status: 'passed',
        iteration: 2,
        passes: [{ iteration: 1, status: 'blocked', reason: 'RESULT_FAILURE' }],
      });
      expect(run.stages['draft']).toMatchObject({
        status: 'passed',
        iteration: 2,
        passes: [
          { iteration: 1, status: 'passed', reason: null, detail: null },
        ],
      });
      expect(run.stages['wrap-up']).not.toHaveProperty('iteration');
    });

    it('logs the blocked tail, the repeat and the next pass of the entry, in that order', async () => {
      const { runId } = await finishedRun(stub());
      const reply = await stub().client.get(
        `/api/runs/${runId}/events?after=0`,
      );
      expectContract(reply, 'GET', '/api/runs/{id}/events');
      const events = (reply.body as { events: RunEvent[] }).events.filter(
        (e) => e.type !== 'console',
      );
      const repeat = events.findIndex((e) => e.type === 'loop_repeat');
      expect(events[repeat]).toMatchObject({
        type: 'loop_repeat',
        entry: 'draft',
        tail: 'review',
        iteration: 2,
        reason: 'RESULT_FAILURE',
      });
      expect(events[repeat - 1]).toMatchObject({
        type: 'stage_state',
        stage: 'review',
        status: 'blocked',
        iteration: 1,
      });
      expect(events[repeat + 1]).toMatchObject({
        type: 'stage_state',
        stage: 'draft',
        status: 'running',
        iteration: 2,
      });
    });

    it('reads each pass of the output, the newest without iteration', async () => {
      const { runId } = await finishedRun(stub());
      const path = (query: string) =>
        `/api/runs/${runId}/stages/review/output${query}`;
      for (const query of ['', '?iteration=1', '?iteration=2']) {
        const reply = await stub().client.get(path(query));
        expectContract(reply, 'GET', OUTPUT);
        expect(reply.status, query).toBe(200);
      }
      const first = await stub().client.get(path('?iteration=1'));
      const newest = await stub().client.get(path(''));
      expect(first.body).not.toEqual(newest.body);
      expectError(
        await stub().client.get(path('?iteration=3')),
        404,
        'no_output',
      );
      for (const bad of ['?iteration=0', '?iteration=21', '?iteration=x']) {
        expectError(await stub().client.get(path(bad)), 400, 'bad_request');
      }
    });
  });

  describe('in a run whose review fails on every pass', () => {
    const stub = useStub({
      ...OPTIONS,
      behavior: { loopFails: { stage: 1, times: 3 } },
    });

    it('halts with LOOP_EXHAUSTED on the last pass and runs no later stage', async () => {
      const { run } = await finishedRun(stub());
      expect(run.status).toBe('halted');
      expect(run.exit_code).toBe(1);
      expect(run.stages['review']).toMatchObject({
        status: 'blocked',
        reason: 'LOOP_EXHAUSTED',
        iteration: 3,
      });
      expect(run.stages['review']?.detail).toMatch(
        /^Last pass ended with RESULT_FAILURE\./,
      );
      expect(run.stages['review']?.passes).toHaveLength(2);
      expect(run.stages['wrap-up']?.status).toBe('pending');
    });
  });
});
