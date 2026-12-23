// SPDX-License-Identifier: Apache-2.0
/**
 * Calls POST /api/runs/{id}/stages/{stage}/input over HTTP. The stub, like the
 * real server on the `fake` harness, opens no stage for typed input, so a
 * message that passes every check before the stage is answered `not_running`.
 * Only a stage whose recipe turns typing on takes one, which the stub alone
 * opens.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_STAGE_MS } from '../core/runs.ts';
import { expectContract, expectError } from '../test-support/contract.ts';
import { useStub, type TestStub, AGENT_KIND } from '../test-support/harness.ts';

const INPUT = '/api/runs/{id}/stages/{stage}/input';
const GOAL = { params: { goal: 'Add a greeting to the README' } };
const UNKNOWN = '20261024-0412-zzzzz';
const NOT_RUNNING = 'The stage is not running, so it takes no message.';

async function start(stub: TestStub): Promise<string> {
  const reply = await stub.client.post('/api/run', GOAL);
  const runId = (reply.body as { run_id: string }).run_id;
  const first = await stub.client.get(`/api/runs/${runId}/events?wait=5`);
  expect((first.body as { events: unknown[] }).events).toHaveLength(1);
  return runId;
}

async function send(
  stub: TestStub,
  runId: string,
  stage: string,
  body: unknown,
) {
  const reply = await stub.client.post(
    `/api/runs/${runId}/stages/${stage}/input`,
    body,
  );
  expectContract(reply, 'POST', INPUT);
  return reply;
}

describe('POST /api/runs/{id}/stages/{stage}/input', () => {
  const stub = useStub({ hold: true });

  it('is 409 not_running for a running stage that opens no input, and the run shows no input_open', async () => {
    const runId = await start(stub());
    const reply = await send(stub(), runId, 'draft', { text: 'hello' });
    expectError(reply, 409, 'not_running');
    expect((reply.body as { error: string }).error).toBe(NOT_RUNNING);
    const run = await stub().client.get(`/api/runs/${runId}`);
    expect(JSON.stringify(run.body)).not.toContain('input_open');
    await stub().release();
  });

  it('checks the body before the run', async () => {
    const runId = await start(stub());
    for (const id of [runId, UNKNOWN, 'not-a-run']) {
      for (const body of [
        {},
        [],
        { text: 1 },
        { text: 'a', more: 1 },
        { text: 'a'.repeat(16 * 1024 + 1) },
        { text: 'é'.repeat(8 * 1024 + 1) },
        { text: 'a\u0000b' },
        { text: '' },
        { text: '  \n\t' },
        { text: '\u200B\uFEFF' },
      ]) {
        expectError(await send(stub(), id, 'draft', body), 400, 'bad_request');
      }
      for (const text of [
        '/compact',
        '  @prompt',
        '\uFEFF/x',
        '\u200B@p',
        'see @ONE.txt',
        '(@x)',
        '"@x"',
        'a,@x',
        'a\u200B@x',
      ]) {
        expectError(
          await send(stub(), id, 'draft', { text }),
          400,
          'input_command',
        );
      }
      for (const text of ['mail a@b.com', 'x@y']) {
        const reply = await send(stub(), id, 'draft', { text });
        expect((reply.body as { code?: string }).code).not.toBe(
          'input_command',
        );
      }
    }
    await stub().release();
  });

  it('is 404 for an unknown run or stage, and a text of exactly 16 KiB passes the body checks', async () => {
    const runId = await start(stub());
    for (const id of [UNKNOWN, 'not-a-run']) {
      const reply = await send(stub(), id, 'draft', { text: 'x' });
      expectError(reply, 404, 'not_found');
      expect((reply.body as { error: string }).error).toBe(
        'There is no run with this id.',
      );
    }
    const stage = await send(stub(), runId, 'nothing', { text: 'x' });
    expectError(stage, 404, 'not_found');
    expect((stage.body as { error: string }).error).toBe(
      'The run has no stage with this name.',
    );
    for (const text of ['a'.repeat(16 * 1024), 'a /b c@d']) {
      expectError(
        await send(stub(), runId, 'draft', { text }),
        409,
        'not_running',
      );
    }
    await stub().release();
  });

  it('is 409 not_running once the run has ended', async () => {
    const runId = await start(stub());
    await stub().release();
    for (let call = 0; call < 20; call++) {
      const run = await stub().client.get(`/api/runs/${runId}`);
      if ((run.body as { run: { status: string } }).run.status !== 'running') {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const reply = await send(stub(), runId, 'draft', { text: 'x' });
    expectError(reply, 409, 'not_running');
  });

  it('takes only POST', async () => {
    const runId = await start(stub());
    const reply = await stub().client.get(
      `/api/runs/${runId}/stages/draft/input`,
    );
    expectError(reply, 405, 'method_not_allowed');
    expect(reply.headers['allow']).toBe('POST');
    await stub().release();
  });
});

describe('POST /api/runs/{id}/stages/{stage}/input when another program runs', () => {
  const stub = useStub({ root: 'busy' });

  it('is 403 not_this_server for the run another program holds', async () => {
    const refused = await stub().client.post('/api/run', GOAL);
    const runId = (refused.body as { run_id: string }).run_id;
    const run = await stub().client.get(`/api/runs/${runId}`);
    const stage = Object.keys(
      (run.body as { run: { stages: Record<string, unknown> } }).run.stages,
    )[0];
    const reply = await send(stub(), runId, stage ?? '', { text: 'x' });
    expectError(reply, 403, 'not_this_server');
    expect((reply.body as { error: string }).error).toBe(
      'This server did not start the run, so it cannot send a message to it.',
    );
  });
});

const TYPED = `format: konductor/1
name: hello
version: 0.1.0
intent:
  outcome: Add a greeting to the README
stages:
  - name: draft
    agent: k-developer
    typed_input: true
  - name: review
    agent: k-quality-assurance
  - name: wrap-up
    agent: k-developer
    typed_input: true
`;

interface Stage {
  status: string;
  input_open?: true;
  input_ends_at?: string;
}

async function stagesOf(
  stub: TestStub,
  runId: string,
): Promise<Record<string, Stage>> {
  const reply = await stub.client.get(`/api/runs/${runId}`);
  expectContract(reply, 'GET', '/api/runs/{id}');
  return (reply.body as { run: { stages: Record<string, Stage> } }).run.stages;
}

async function consoleOf(stub: TestStub, runId: string) {
  const reply = await stub.client.get(`/api/runs/${runId}/events`);
  const { events } = reply.body as {
    events: {
      type: string;
      seq: number;
      stage: string;
      n: number;
      text: string;
    }[];
  };
  return events.filter((event) => event.type === 'console');
}

describe('POST /api/runs/{id}/stages/{stage}/input for a stage whose recipe turns typing on', () => {
  const stub = useStub({ files: { hello: TYPED } });

  it('shows input_open and its end only on that stage while it runs', async () => {
    const runId = await start(stub());
    const stages = await stagesOf(stub(), runId);
    expect(stages.draft).toMatchObject({ status: 'running', input_open: true });
    expect(stages.draft?.input_ends_at).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(stages.review).toEqual({
      ...AGENT_KIND,
      status: 'pending',
      outputs: [],
    });
    stub().clock.advance(DEFAULT_STAGE_MS);
    const later = await stagesOf(stub(), runId);
    expect(later.draft).toEqual({
      ...AGENT_KIND,
      status: 'passed',
      outputs: [],
      output_bytes: expect.any(Number),
    });
    expect(JSON.stringify(later)).not.toContain('input_open');
  });

  it('queues none ahead, and the text comes back as [input] console lines after the lines before it', async () => {
    const runId = await start(stub());
    stub().clock.advance(DEFAULT_STAGE_MS / 2);
    const before = await consoleOf(stub(), runId);
    const reply = await send(stub(), runId, 'draft', {
      text: 'Also cover the error path.\r\n\r\nAnd the empty case.\n',
    });
    expect(reply.status).toBe(202);
    expect(reply.body).toEqual({ queued: 0 });
    const after = await consoleOf(stub(), runId);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after.slice(before.length)).toMatchObject([
      {
        stage: 'draft',
        n: before.length + 1,
        text: '[input] Also cover the error path.',
      },
      { stage: 'draft', n: before.length + 2, text: '[input]' },
      {
        stage: 'draft',
        n: before.length + 3,
        text: '[input] And the empty case.',
      },
    ]);
    stub().clock.advance(DEFAULT_STAGE_MS);
    const ns = (await consoleOf(stub(), runId))
      .filter((event) => event.stage === 'draft')
      .map((event) => event.n);
    expect(ns).toEqual(ns.map((_, at) => at + 1));
  });

  it('is 409 not_running for a stage of the recipe that leaves typing off', async () => {
    const runId = await start(stub());
    stub().clock.advance(DEFAULT_STAGE_MS);
    const reply = await send(stub(), runId, 'review', { text: 'x' });
    expectError(reply, 409, 'not_running');
  });

  it('is 409 input_limit after 20 messages, with the contract sentence', async () => {
    const runId = await start(stub());
    for (let message = 0; message < 20; message++) {
      expect(
        (await send(stub(), runId, 'draft', { text: `m${message}` })).status,
      ).toBe(202);
    }
    const reply = await send(stub(), runId, 'draft', { text: 'one more' });
    expectError(reply, 409, 'input_limit');
    expect((reply.body as { error: string }).error).toBe(
      'The stage takes no more typed messages: it has had 20 typed turns, or 20 messages wait for the next one.',
    );
  });

  it('counts the 20 messages per stage, so a later typed stage takes its own', async () => {
    const runId = await start(stub());
    for (let message = 0; message < 20; message++) {
      await send(stub(), runId, 'draft', { text: `m${message}` });
    }
    stub().clock.advance(2 * DEFAULT_STAGE_MS);
    const reply = await send(stub(), runId, 'wrap-up', { text: 'first' });
    expect(reply.status).toBe(202);
  });

  it('keeps the typed lines in the output of a run stopped after them', async () => {
    const runId = await start(stub());
    await send(stub(), runId, 'draft', { text: 'kept' });
    await stub().client.post(`/api/runs/${runId}/stop`, {});
    const texts = (await consoleOf(stub(), runId)).map((event) => event.text);
    expect(texts).toContain('[input] kept');
  });
});

const TYPED_REVIEW = `format: konductor/1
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
    typed_input: true
  - name: wrap-up
    agent: k-developer
`;

describe('POST /api/runs/{id}/stages/{stage}/input for a resumed run', () => {
  const stub = useStub({
    files: { hello: TYPED_REVIEW },
    behavior: { blocks: { stage: 1, reason: 'RESULT_FAILURE' } },
  });

  it('takes a typed message on the stage the resume runs, and the carried stage stays passed', async () => {
    const started = await stub().client.post('/api/run', GOAL);
    const old = (started.body as { run_id: string }).run_id;
    stub().clock.advance(4 * DEFAULT_STAGE_MS);
    const resumed = await stub().client.post(`/api/runs/${old}/resume`, {});
    expect(resumed.status).toBe(202);
    const runId = (resumed.body as { run_id: string }).run_id;
    expect((await stagesOf(stub(), runId)).review).toMatchObject({
      status: 'running',
      input_open: true,
    });

    const reply = await send(stub(), runId, 'review', { text: 'Look again.' });

    expect(reply.status).toBe(202);
    const stages = await stagesOf(stub(), runId);
    expect(stages.draft).toEqual({
      ...AGENT_KIND,
      status: 'passed',
      outputs: ['DRAFT.md'],
    });
    expect(stages.review).toMatchObject({ status: 'running' });
    const texts = (await consoleOf(stub(), runId)).map((event) => event.text);
    expect(texts).toContain('[input] Look again.');
    // The events of the run still carry `draft` at its start and run `review`, as before the message.
    const events = await stub().client.get(`/api/runs/${runId}/events`);
    const states = (
      events.body as {
        events: { type: string; stage?: string; status?: string }[];
      }
    ).events
      .filter((event) => event.type === 'stage_state')
      .map((event) => `${event.stage} ${event.status}`);
    expect(states).toEqual(['draft running', 'draft passed', 'review running']);
  });
});
