// SPDX-License-Identifier: Apache-2.0
/**
 * Calls POST /api/runs/{id}/stages/{stage}/input over HTTP. The stub, like the
 * real server on the `fake` harness, opens no stage for typed input, so a
 * message that passes every check before the stage is answered `not_running`.
 */
import { describe, expect, it } from 'vitest';
import { expectContract, expectError } from '../test-support/contract.ts';
import { useStub, type TestStub } from '../test-support/harness.ts';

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
