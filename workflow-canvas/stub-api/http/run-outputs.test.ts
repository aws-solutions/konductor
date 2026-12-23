// SPDX-License-Identifier: Apache-2.0
/**
 * The outputs of each stage of a run, over HTTP: the paths the result of a
 * stage reported, shown once it passed. Against the real server the first
 * stage of each run is held on a pipe until `release()`, so no test depends on
 * how fast its fake harness runs.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_STAGE_MS } from '../core/runs.ts';
import { expectContract } from '../test-support/contract.ts';
import { useStub, type TestStub, AGENT_KIND } from '../test-support/harness.ts';

const RUN = '/api/run';
const RUNS = '/api/runs/{id}';
const EVENTS = '/api/runs/{id}/events';
const GOAL = { params: { goal: 'Add a greeting to the README' } };

const WITH_OUTPUTS = `format: konductor/1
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
    outputs:
      notes: docs/NOTES.md
      summary: SUMMARY.md
  - name: wrap-up
    agent: k-developer
`;

interface StageView {
  status: string;
  reason?: string;
  outputs: string[];
}

async function start(stub: TestStub): Promise<string> {
  const reply = await stub.client.post(RUN, GOAL);
  expectContract(reply, 'POST', RUN);
  return (reply.body as { run_id: string }).run_id;
}

async function stagesOf(
  stub: TestStub,
  runId: string,
): Promise<Record<string, StageView>> {
  const reply = await stub.client.get(`/api/runs/${runId}`);
  expectContract(reply, 'GET', RUNS);
  return (reply.body as { run: { stages: Record<string, StageView> } }).run
    .stages;
}

async function stageEvents(stub: TestStub, runId: string) {
  const reply = await stub.client.get(`/api/runs/${runId}/events`);
  expectContract(reply, 'GET', EVENTS);
  const { events } = reply.body as {
    events: { type: string; stage: string; status: string }[];
  };
  return events.filter((event) => event.type === 'stage_state');
}

describe('the outputs of the stages of a run', () => {
  const stub = useStub({ files: { hello: WITH_OUTPUTS }, hold: true });

  it('are empty for every stage while the first one runs', async () => {
    const runId = await start(stub());
    expect(await stagesOf(stub(), runId)).toEqual({
      draft: { ...AGENT_KIND, status: 'running', outputs: [] },
      review: { ...AGENT_KIND, status: 'pending', outputs: [] },
      'wrap-up': { ...AGENT_KIND, status: 'pending', outputs: [] },
    });
  });

  it('show what each stage reported once it passed, in the order of the file', async () => {
    const runId = await start(stub());
    await stub().release();
    stub().clock.advance(3 * DEFAULT_STAGE_MS);
    expect(await stagesOf(stub(), runId)).toEqual({
      draft: {
        ...AGENT_KIND,
        status: 'passed',
        outputs: ['DRAFT.md'],
        output_bytes: expect.any(Number),
      },
      review: {
        ...AGENT_KIND,
        status: 'passed',
        outputs: ['docs/NOTES.md', 'SUMMARY.md'],
        output_bytes: expect.any(Number),
      },
      'wrap-up': {
        ...AGENT_KIND,
        status: 'passed',
        outputs: [],
        output_bytes: expect.any(Number),
      },
    });
  });

  it('come with the passed event of a stage, and with no other stage event', async () => {
    const runId = await start(stub());
    await stub().release();
    stub().clock.advance(3 * DEFAULT_STAGE_MS);
    const seen = await stageEvents(stub(), runId);
    expect(seen.map((e) => `${e.stage} ${e.status}`)).toEqual([
      'draft running',
      'draft passed',
      'review running',
      'review passed',
      'wrap-up running',
      'wrap-up passed',
    ]);
    expect(
      seen.map((event) => (event as { outputs?: string[] }).outputs),
    ).toEqual([
      undefined,
      ['DRAFT.md'],
      undefined,
      ['docs/NOTES.md', 'SUMMARY.md'],
      undefined,
      [],
    ]);
  });
});

describe('the outputs of a run that halts at its second stage', () => {
  const stub = useStub({
    files: { hello: WITH_OUTPUTS },
    hold: true,
    behavior: { blocks: { stage: 1, reason: 'RESULT_FAILURE' } },
  });

  it('are kept for the stage that passed, and empty for the blocked one that declares some', async () => {
    const runId = await start(stub());
    await stub().release();
    stub().clock.advance(3 * DEFAULT_STAGE_MS);
    expect(await stagesOf(stub(), runId)).toEqual({
      draft: {
        ...AGENT_KIND,
        status: 'passed',
        outputs: ['DRAFT.md'],
        output_bytes: expect.any(Number),
      },
      review: {
        ...AGENT_KIND,
        status: 'blocked',
        reason: 'RESULT_FAILURE',
        outputs: [],
        output_bytes: expect.any(Number),
      },
      'wrap-up': { ...AGENT_KIND, status: 'pending', outputs: [] },
    });
  });

  it('are not on the blocked event of the stage', async () => {
    const runId = await start(stub());
    await stub().release();
    stub().clock.advance(3 * DEFAULT_STAGE_MS);
    const blocked = (await stageEvents(stub(), runId)).find(
      (event) => event.status === 'blocked',
    );
    expect(blocked).toMatchObject({ stage: 'review', status: 'blocked' });
    expect(blocked).not.toHaveProperty('outputs');
  });
});
