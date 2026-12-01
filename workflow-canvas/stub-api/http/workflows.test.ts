// SPDX-License-Identifier: Apache-2.0
/** Calls the create route over HTTP and checks every answer. */
import { describe, expect, it } from 'vitest';
import { isName, MAX_TEXT_BYTES } from '../core/contract.ts';
import {
  DEFAULT_OUTCOME,
  firstAgent,
  newWorkflowText,
} from '../core/new-workflow.ts';
import { DEFAULT_STAGE_MS } from '../core/runs.ts';
import { expectContract, expectError } from '../test-support/contract.ts';
import { useStub } from '../test-support/harness.ts';

const PATH = '/api/workflows';
const TWO_STAGES = `format: konductor/1
name: two-stages
version: 0.1.0
intent:
  outcome: The change is reviewed
stages:
  - name: draft
    agent: k-developer
  - name: review
    agent: k-quality-assurance
`;

describe('POST /api/workflows with a text of its own', () => {
  const stub = useStub();

  it('writes the text as sent and makes it the editable root', async () => {
    const reply = await stub().client.post(PATH, {
      name: 'two-stages',
      text: TWO_STAGES,
    });

    expectContract(reply, 'POST', PATH);
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({
      name: 'two-stages',
      text: TWO_STAGES,
      read_only: false,
      view: { name: 'two-stages' },
      diagnostics: [],
    });
    expect(await stub().client.get('/api/workflow')).toMatchObject({
      status: 200,
      body: { name: 'two-stages', text: TWO_STAGES, read_only: false },
    });
  });

  it('leaves the new workflow untrusted, as a library copy is', async () => {
    await stub().client.post(PATH, { name: 'two-stages', text: TWO_STAGES });

    const run = await stub().client.post('/api/run', {
      name: 'two-stages',
      params: { goal: 'Review this change' },
    });

    expectError(run, 409, 'trust_required');
    expect(run.body).toMatchObject({
      fix: expect.stringContaining('konductor flow trust two-stages'),
    });
  });

  it('refuses a text whose name key is another workflow', async () => {
    const reply = await stub().client.post(PATH, {
      name: 'other-name',
      text: TWO_STAGES,
    });

    expectError(reply, 422, 'invalid_workflow');
    expect(reply.body).toMatchObject({
      diagnostics: [expect.objectContaining({ code: 'NAME_MISMATCH' })],
    });
  });

  it('refuses an invalid text with the diagnostics of a save', async () => {
    const reply = await stub().client.post(PATH, {
      name: 'broken',
      text: 'format: konductor/1\nversion: 0.1.0\nstages: []\n',
    });

    expectError(reply, 422, 'invalid_workflow');
    expect(reply.body).toMatchObject({
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ code: 'MISSING_KEY' }),
      ]),
    });
  });

  it('refuses a text over the byte limit', async () => {
    const prompt = 'a'.repeat(MAX_TEXT_BYTES);
    expectError(
      await stub().client.post(PATH, {
        name: 'too-large',
        text: `${TWO_STAGES}    prompt: ${prompt}\n`,
      }),
      413,
      'too_large',
    );
  });

  it('writes no file when it refuses the text', async () => {
    await stub().client.post(PATH, { name: 'broken', text: 'format: [\n' });

    expect(await stub().client.get('/api/workflow')).toMatchObject({
      status: 200,
      body: { name: 'hello' },
    });
  });
});

describe('POST /api/workflows with no text', () => {
  const stub = useStub();

  it('writes the smallest valid workflow and opens it', async () => {
    const reply = await stub().client.post(PATH, { name: 'my-workflow' });

    expectContract(reply, 'POST', PATH);
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({
      name: 'my-workflow',
      text: newWorkflowText('my-workflow'),
      read_only: false,
      diagnostics: [],
      view: {
        name: 'my-workflow',
        intent: { outcome: DEFAULT_OUTCOME },
        stages: [{ name: 'agent-1', kind: 'agent', agent: firstAgent() }],
      },
    });
  });

  it('names the first agent that GET /api/agents lists', async () => {
    const agents = await stub().client.get('/api/agents');
    const first = (agents.body as { agents: { id: string }[] }).agents[0]!;

    const reply = await stub().client.post(PATH, { name: 'my-workflow' });

    expect(reply.body).toMatchObject({
      view: { stages: [{ agent: first.id }] },
    });
  });
});

describe('POST /api/workflows with no agent to name', () => {
  const stub = useStub({ agents: [] });

  it('refuses a create with no text and says how to fix it', async () => {
    const reply = await stub().client.post(PATH, { name: 'my-workflow' });

    expectError(reply, 409, 'no_agents');
    expect(reply.body).toMatchObject({
      fix: expect.stringContaining('konductor install'),
    });
    expect(await stub().client.get('/api/workflow')).toMatchObject({
      status: 200,
      body: { name: 'hello' },
    });
  });

  it('still creates from a text of the caller own, which names its agents', async () => {
    const reply = await stub().client.post(PATH, {
      name: 'two-stages',
      text: TWO_STAGES,
    });

    expectContract(reply, 'POST', PATH);
    expect(reply.body).toMatchObject({ name: 'two-stages', text: TWO_STAGES });
  });

  it('reports the empty catalog on GET /api/agents too', async () => {
    expect(await stub().client.get('/api/agents')).toMatchObject({
      status: 200,
      body: { agents: [] },
    });
  });
});

describe('POST /api/workflows when the workspace is busy', () => {
  const stub = useStub();

  it('creates nothing while a run is active, then creates after it', async () => {
    const started = await stub().client.post('/api/run', {
      name: 'hello',
      params: { goal: 'Keep the root active' },
    });
    expect(started.status).toBe(202);
    const runId = (started.body as { run_id: string }).run_id;

    const refused = await stub().client.post(PATH, { name: 'my-workflow' });
    expectError(refused, 409, 'already_running');
    expect(refused.body).toMatchObject({ run_id: runId });
    expect(await stub().client.get('/api/workflow')).toMatchObject({
      status: 200,
      body: { name: 'hello' },
    });

    stub().clock.advance(2 * DEFAULT_STAGE_MS);
    expect(
      await stub().client.post(PATH, { name: 'my-workflow' }),
    ).toMatchObject({ status: 200, body: { name: 'my-workflow' } });
  });
});

describe('POST /api/workflows on a name it cannot use', () => {
  const stub = useStub();

  it('never overwrites an existing workflow', async () => {
    expectError(
      await stub().client.post(PATH, { name: 'hello' }),
      409,
      'conflict',
    );
    expect(await stub().client.get('/api/workflow')).toMatchObject({
      status: 200,
      body: { name: 'hello', text: expect.stringContaining('name: hello') },
    });
  });

  it.each(['Other', '-new', 'a'.repeat(65)])(
    'reuses the workflow name rule for %j',
    async (name) => {
      expect(isName(name)).toBe(false);
      expectError(await stub().client.post(PATH, { name }), 400, 'bad_name');
    },
  );

  it.each([
    ['no name', {}],
    ['a name that is not a string', { name: 7 }],
    ['a text that is not a string', { name: 'my-workflow', text: 7 }],
    ['an unknown field', { name: 'my-workflow', extra: true }],
  ])('refuses a body with %s', async (_kind, body) => {
    expectError(await stub().client.post(PATH, body), 400, 'bad_request');
  });

  it('refuses a method the contract does not give the path', async () => {
    expectError(
      await stub().client.call('GET', PATH),
      405,
      'method_not_allowed',
    );
  });
});
