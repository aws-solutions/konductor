// SPDX-License-Identifier: Apache-2.0
/**
 * Calls POST /api/runs/{id}/stop over HTTP. Against the real server the first
 * stage of each run is held on a pipe, so the run is still there when the stop
 * arrives, and the stop is what ends it. The stub ends the run at once.
 */
import { describe, expect, it } from 'vitest';
import { expectContract, expectError } from '../test-support/contract.ts';
import { useStub, type TestStub, AGENT_KIND } from '../test-support/harness.ts';

const STOP = '/api/runs/{id}/stop';
const GOAL = { params: { goal: 'Add a greeting to the README' } };
const NOT_RUNNING = 'The run is not running, so there is nothing to stop.';
/** The most calls that a follower makes before the test gives up on the end of a run. */
const MOST_CALLS = 20;

interface Event {
  seq: number;
  type: string;
  stage?: string;
  status?: string;
  reason?: string;
  exit_code?: number;
}

interface Page {
  events: Event[];
  next: number;
  finished: boolean;
}

interface RunBody {
  run: {
    run_id: string;
    status: string;
    exit_code: number | null;
    stages: Record<string, { status: string; reason?: string }>;
  };
}

async function start(stub: TestStub): Promise<string> {
  const reply = await stub.client.post('/api/run', GOAL);
  const runId = (reply.body as { run_id: string }).run_id;
  // The server writes the first event just after the state, so the first call waits for it.
  const first = await stub.client.get(`/api/runs/${runId}/events?wait=5`);
  expect((first.body as Page).events).toHaveLength(1);
  return runId;
}

async function stop(stub: TestStub, runId: string, body: unknown = {}) {
  const reply = await stub.client.post(`/api/runs/${runId}/stop`, body);
  expectContract(reply, 'POST', STOP);
  return reply;
}

/** The events that are not console lines, from the start of a run to its end. */
async function eventsToTheEnd(stub: TestStub, runId: string): Promise<Event[]> {
  let after = 0;
  const seen: Event[] = [];
  for (let call = 0; call < MOST_CALLS; call++) {
    const reply = await stub.client.get(
      `/api/runs/${runId}/events?after=${after}&wait=5`,
    );
    const page = reply.body as Page;
    seen.push(...page.events.filter((event) => event.type !== 'console'));
    after = page.next;
    if (page.finished) return seen;
  }
  throw new Error(`the run did not end in ${MOST_CALLS} calls`);
}

async function runOf(stub: TestStub, runId: string): Promise<RunBody['run']> {
  const reply = await stub.client.get(`/api/runs/${runId}`);
  return (reply.body as RunBody).run;
}

describe('POST /api/runs/{id}/stop', () => {
  const stub = useStub({ hold: true });

  it('answers 202 with the run as it was, and the run ends blocked for STOPPED', async () => {
    const runId = await start(stub());
    const reply = await stop(stub(), runId);
    expect(reply.status).toBe(202);
    const { run } = reply.body as RunBody;
    expect(run.run_id).toBe(runId);
    expect(run.status).toBe('running');
    expect(run.exit_code).toBeNull();

    const events = await eventsToTheEnd(stub(), runId);
    expect(events.map((e) => [e.type, e.stage, e.status, e.reason])).toEqual([
      ['stage_state', 'draft', 'running', undefined],
      ['stage_state', 'draft', 'blocked', 'STOPPED'],
      ['run_finished', undefined, 'halted', undefined],
    ]);
    expect(events.at(-1)?.exit_code).toBe(1);

    const ended = await runOf(stub(), runId);
    expect(ended.status).toBe('halted');
    expect(ended.exit_code).toBe(1);
    expect(ended.stages['draft']).toEqual({
      ...AGENT_KIND,
      status: 'blocked',
      reason: 'STOPPED',
      outputs: [],
    });
    expect(ended.stages['review']).toEqual({
      ...AGENT_KIND,
      status: 'pending',
      outputs: [],
    });
  });

  it('is 409 not_running for a run that ended, and the run stays as it was', async () => {
    const runId = await start(stub());
    await stub().release();
    await eventsToTheEnd(stub(), runId);
    const before = await runOf(stub(), runId);
    expect(before.status).toBe('passed');

    const reply = await stop(stub(), runId);
    expectError(reply, 409, 'not_running');
    expect((reply.body as { error: string }).error).toBe(NOT_RUNNING);
    expect(await runOf(stub(), runId)).toEqual(before);
  });

  it('is 409 not_running for a run that a stop ended', async () => {
    const runId = await start(stub());
    await stop(stub(), runId);
    await eventsToTheEnd(stub(), runId);
    expectError(await stop(stub(), runId), 409, 'not_running');
  });

  it.each(['20261024-0412-99999', 'not-a-run-id'])(
    'is not_found for the run %s',
    async (runId) => {
      expectError(await stop(stub(), runId), 404, 'not_found');
    },
  );

  it('checks the body before the run', async () => {
    const unknown = await stop(stub(), '20261024-0412-99999', { force: true });
    expectError(unknown, 400, 'bad_request');
    const runId = await start(stub());
    expectError(await stop(stub(), runId, { force: true }), 400, 'bad_request');
    expect((await runOf(stub(), runId)).status).toBe('running');
  });

  it('asks for the token, its own Host and Origin, and a POST', async () => {
    const runId = await start(stub());
    const path = `/api/runs/${runId}/stop`;
    const { client, stub: server } = stub();
    expectError(
      await client.post(path, {}, { headers: { authorization: undefined } }),
      401,
      'unauthorized',
    );
    expectError(
      await client.post(
        path,
        {},
        { headers: { host: `example.com:${server.port}` } },
      ),
      403,
      'forbidden_host',
    );
    expectError(
      await client.post(
        path,
        {},
        { headers: { origin: 'http://example.com' } },
      ),
      403,
      'forbidden_origin',
    );
    const get = await client.get(path);
    expectError(get, 405, 'method_not_allowed');
    expect(get.headers['allow']).toBe('POST');
    // None of the refused calls stopped the run.
    expect((await runOf(stub(), runId)).status).toBe('running');
  });
});

describe('POST /api/runs/{id}/stop of a run that another program holds', () => {
  const stub = useStub({ root: 'busy' });

  it('answers 202 with the run, whichever program started it', async () => {
    const refused = await stub().client.post('/api/run', GOAL);
    const runId = (refused.body as { run_id: string }).run_id;
    const reply = await stop(stub(), runId);
    expect(reply.status).toBe(202);
    expect((reply.body as RunBody).run).toMatchObject({
      run_id: runId,
      status: 'running',
    });
  });
});
