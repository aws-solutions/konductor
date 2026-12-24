// SPDX-License-Identifier: Apache-2.0
/**
 * Calls POST /api/runs/{id}/resume over HTTP. Each run of the workflow below
 * halts at `review`, on the stub and on the real server alike, so a resumed
 * run carries `draft` and halts at `review` again. The real server compares
 * the kept hash of `DRAFT.md`, which its fake harness wrote; the stub has no
 * project files.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_STAGE_MS } from '../core/runs.ts';
import { expectContract, expectError } from '../test-support/contract.ts';
import { useStub, type TestStub, AGENT_KIND } from '../test-support/harness.ts';

const RESUME = '/api/runs/{id}/resume';
const GOAL = { params: { goal: 'Add a greeting to the README' } };

const THREE_STAGES = `format: konductor/1
name: hello
version: 0.1.0
intent:
  outcome: Add a greeting to the README
stages:
  - name: draft
    agent: k-developer
    outputs:
      design: DRAFT.md
  - name: review
    agent: k-quality-assurance
  - name: wrap-up
    agent: k-developer
`;

interface RunView {
  run_id: string;
  status: string;
  resumed_from?: string;
  stages: Record<
    string,
    { status: string; reason?: string; outputs: string[] }
  >;
}

interface Event {
  type: string;
  stage?: string;
  status?: string;
}

async function startRun(stub: TestStub): Promise<string> {
  const reply = await stub.client.post('/api/run', GOAL);
  expect(reply.status).toBe(202);
  return (reply.body as { run_id: string }).run_id;
}

async function runOf(stub: TestStub, runId: string): Promise<RunView> {
  const reply = await stub.client.get(`/api/runs/${runId}`);
  expect(reply.status).toBe(200);
  return (reply.body as { run: RunView }).run;
}

/** Lets every run end: on the stub the clock moves, on the real server this waits for the run. */
function settle(stub: TestStub): void {
  stub.clock.advance(4 * DEFAULT_STAGE_MS);
}

async function halted(stub: TestStub): Promise<string> {
  const runId = await startRun(stub);
  settle(stub);
  expect((await runOf(stub, runId)).status).toBe('halted');
  return runId;
}

async function resume(stub: TestStub, runId: string, body: unknown = {}) {
  const reply = await stub.client.post(`/api/runs/${runId}/resume`, body);
  expectContract(reply, 'POST', RESUME);
  return reply;
}

function expectRefused(
  reply: Awaited<ReturnType<typeof resume>>,
  reason: string,
): void {
  expectError(reply, 409, 'cannot_resume');
  expect((reply.body as { reason?: string }).reason).toBe(reason);
}

describe('POST /api/runs/{id}/resume of a run that halted', () => {
  const stub = useStub({
    files: { hello: THREE_STAGES },
    behavior: { blocks: { stage: 1, reason: 'RESULT_FAILURE' } },
  });

  it('starts a new run that carries the passed stage, names the old run, and leaves the old run as it was', async () => {
    const old = await halted(stub());
    const before = await runOf(stub(), old);
    const reply = await resume(stub(), old);
    expect(reply.status).toBe(202);
    const body = reply.body as { run_id: string; resumed_from: string };
    expect(body.resumed_from).toBe(old);
    expect(body.run_id).not.toBe(old);
    settle(stub());
    const run = await runOf(stub(), body.run_id);
    expect(run.resumed_from).toBe(old);
    expect(run.status).toBe('halted');
    expect(run.stages).toEqual({
      draft: { ...AGENT_KIND, status: 'passed', outputs: ['DRAFT.md'] },
      review: {
        ...AGENT_KIND,
        status: 'blocked',
        reason: 'RESULT_FAILURE',
        outputs: [],
        output_bytes: expect.any(Number),
      },
      'wrap-up': { ...AGENT_KIND, status: 'pending', outputs: [] },
    });
    expect(await runOf(stub(), old)).toEqual(before);
    const params = (await runOf(stub(), body.run_id)) as { params?: unknown };
    expect(params.params).toMatchObject(GOAL.params);
  });

  it('gives the carried stage its running and passed events at the start, before the stage that runs', async () => {
    const old = await halted(stub());
    const reply = await resume(stub(), old);
    const runId = (reply.body as { run_id: string }).run_id;
    settle(stub());
    const events = await stub().client.get(`/api/runs/${runId}/events`);
    const states = (events.body as { events: Event[] }).events
      .filter((event) => event.type !== 'console')
      .map((event) => `${event.stage ?? event.type}:${event.status ?? ''}`);
    expect(states).toEqual([
      'draft:running',
      'draft:passed',
      'review:running',
      'review:blocked',
      'run_finished:halted',
    ]);
  });

  it('runs an earlier stage again when from_stage names it', async () => {
    const old = await halted(stub());
    const reply = await resume(stub(), old, { from_stage: 'draft' });
    expect(reply.status).toBe(202);
    const runId = (reply.body as { run_id: string }).run_id;
    settle(stub());
    const run = await runOf(stub(), runId);
    expect(run.stages['draft']?.status).toBe('passed');
    expect(run.stages['review']?.status).toBe('blocked');
  });

  it('refuses a from_stage after the first stage that did not pass, and one that is no stage', async () => {
    const old = await halted(stub());
    expectRefused(
      await resume(stub(), old, { from_stage: 'wrap-up' }),
      'from_stage_later',
    );
    expectError(
      await resume(stub(), old, { from_stage: 'deploy' }),
      400,
      'bad_request',
    );
  });

  it('refuses a body with another field or a from_stage that is not a string', async () => {
    const old = await halted(stub());
    expectError(
      await resume(stub(), old, { from: 'draft' }),
      400,
      'bad_request',
    );
    expectError(
      await resume(stub(), old, { from_stage: 1 }),
      400,
      'bad_request',
    );
  });

  it('refuses a run whose workflow changed since it started', async () => {
    const old = await halted(stub());
    const loaded = (await stub().client.get('/api/workflow')).body as {
      hash: string;
    };
    const saved = await stub().client.put('/api/workflow', {
      text: `${THREE_STAGES}# edited after the run\n`,
      base_hash: loaded.hash,
    });
    expect(saved.status).toBe(200);
    expectRefused(await resume(stub(), old), 'workflow_changed');
  });

  it('is a 404 not_found for a run that does not exist and for a malformed id', async () => {
    for (const id of ['20261024-0412-zzzzz', 'not-a-run-id']) {
      expectError(await resume(stub(), id), 404, 'not_found');
    }
  });
});

describe('POST /api/runs/{id}/resume of a run that did not halt', () => {
  const stub = useStub();

  it('refuses a run that passed with not_halted', async () => {
    const runId = await startRun(stub());
    settle(stub());
    expect((await runOf(stub(), runId)).status).toBe('passed');
    expectRefused(await resume(stub(), runId), 'not_halted');
  });
});
