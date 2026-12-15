// SPDX-License-Identifier: Apache-2.0
/**
 * Calls GET /api/runs/{id}/events over HTTP. On the stub a long poll moves a
 * fake clock. Against the real server the first stage of each run is held on a
 * pipe until `release()`, so no test depends on how fast its fake harness runs.
 */
import { describe, expect, it } from 'vitest';
import { CONSOLE_GRACE_MS, DEFAULT_STAGE_MS } from '../core/runs.ts';
import { expectContract, expectError } from '../test-support/contract.ts';
import { expectGuardedGet } from '../test-support/guarded.ts';
import { useStub, type TestStub } from '../test-support/harness.ts';
import { SERVER_BIN } from '../test-support/real-server.ts';

const EVENTS = '/api/runs/{id}/events';
const GOAL = { params: { goal: 'Add a greeting to the README' } };
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
/** The most calls that a follower makes before the test gives up on the end of a run. A run has 9 events. */
const MOST_CALLS = 20;

interface Page {
  events: { seq: number; type: string; stage?: string; status?: string }[];
  next: number;
  finished: boolean;
}

async function start(stub: TestStub): Promise<string> {
  const reply = await stub.client.post('/api/run', GOAL);
  const runId = (reply.body as { run_id: string }).run_id;
  // The server writes the first event just after the state, so the first call
  // waits for it. A call with `after=1` before then is above the last seq.
  const first = await page(stub, runId, '?wait=5');
  expect(first.events).toHaveLength(1);
  return runId;
}

async function events(stub: TestStub, runId: string, query = '') {
  const reply = await stub.client.get(`/api/runs/${runId}/events${query}`);
  expectContract(reply, 'GET', EVENTS);
  return reply;
}

async function page(stub: TestStub, runId: string, query = ''): Promise<Page> {
  const reply = await events(stub, runId, query);
  expect(reply.status).toBe(200);
  return reply.body as Page;
}

/**
 * Follows a run to its end in calls that wait up to 5 seconds, and gives what
 * they read. The test fails when the run has not ended after `MOST_CALLS`.
 */
async function follow(stub: TestStub, runId: string): Promise<Page['events']> {
  let after = 0;
  const seen: Page['events'] = [];
  for (let call = 0; call < MOST_CALLS; call++) {
    const read = await page(stub, runId, `?after=${after}&wait=5`);
    seen.push(...read.events);
    after = read.next;
    if (read.finished) return seen;
  }
  throw new Error(`the run did not end in ${MOST_CALLS} calls`);
}

describe('GET /api/runs/{id}/events', () => {
  const stub = useStub({ hold: true });

  it('answers at once with the events so far', async () => {
    const runId = await start(stub());
    expect(await page(stub(), runId)).toEqual({
      events: [
        {
          seq: 1,
          run_id: runId,
          at: expect.stringMatching(TIMESTAMP),
          type: 'stage_state',
          stage: 'draft',
          status: 'running',
        },
      ],
      next: 1,
      finished: false,
    });
  });

  it('waits for the next event, then answers with it', async () => {
    const runId = await start(stub());
    const before = stub().clock.now();
    const poll = page(stub(), runId, '?after=1&wait=25');
    await stub().release();
    const { events } = await poll;
    expect(events[0]).toMatchObject({ seq: 2, type: 'console' });
    // On the real server the release can land before the poll does, so this case
    // does not prove that the poll waited: the Rust test of the server that holds
    // a run on a pipe (`a_poll_that_waits_is_answered_when_the_held_stage_is_released`)
    // does. The stub moves its clock for the time a long poll waits.
    if (!SERVER_BIN) {
      expect(stub().clock.now() - before).toBe(DEFAULT_STAGE_MS / 3);
    }
  });

  it('answers with no events when the wait ends first', async () => {
    const runId = await start(stub());
    const before = stub().clock.now();
    expect(await page(stub(), runId, '?after=1&wait=0')).toEqual({
      events: [],
      next: 1,
      finished: false,
    });
    expect(stub().clock.now()).toBe(before);
  });

  it('resumes from a seq, and follows the run to its end', async () => {
    const runId = await start(stub());
    await stub().release();
    const seen = await follow(stub(), runId);
    expect(seen.map((e) => `${e.seq} ${e.type}`).at(-1)).toBe('9 run_finished');
    expect(seen).toHaveLength(9);
  });

  // The real server keeps console lines for 60 seconds by its own clock, which
  // the Rust tests of the server pin with a clock they move.
  it('gives a follower the last lines of a run that just finished', async () => {
    const runId = await start(stub());
    stub().clock.advance(DEFAULT_STAGE_MS);
    const seen = await page(stub(), runId);
    expect(seen.events.at(-1)).toMatchObject({ seq: 5, stage: 'review' });
    stub().clock.advance(DEFAULT_STAGE_MS + CONSOLE_GRACE_MS - 1000);
    const read = await page(stub(), runId, `?after=${seen.next}&wait=25`);
    expect(read.finished).toBe(true);
    expect(read.events.map((e) => [e.seq, e.type])).toEqual([
      [6, 'console'],
      [7, 'console'],
      [8, 'stage_state'],
      [9, 'run_finished'],
    ]);
  });

  it('answers at once for a run that finished over a minute ago, with no console line', async () => {
    const runId = await start(stub());
    stub().clock.advance(2 * DEFAULT_STAGE_MS + CONSOLE_GRACE_MS);
    const before = stub().clock.now();
    const read = await page(stub(), runId, '?wait=25');
    expect(stub().clock.now()).toBe(before);
    expect(read.finished).toBe(true);
    expect(read.events.map((e) => e.seq)).toEqual([1, 4, 5, 8, 9]);
  });

  it.each([
    ['an after that is not a number', '?after=x'],
    ['a negative after', '?after=-1'],
    ['an after with a leading zero', '?after=01'],
    ['an after given twice', '?after=0&after=0'],
    ['a wait over 25 seconds', '?wait=26'],
    ['a wait that is not whole', '?wait=1.5'],
    ['a wait given twice', '?wait=1&wait=1'],
  ])('is a bad request with %s', async (_, query) => {
    const runId = await start(stub());
    expectError(await events(stub(), runId, query), 400, 'bad_request');
  });

  it('is a bad request with an after above the last seq of the run', async () => {
    const runId = await start(stub());
    expectError(await events(stub(), runId, '?after=2'), 400, 'bad_request');
  });

  it('answers an after above the last seq of a finished run with no events and finished', async () => {
    const runId = await start(stub());
    await stub().release();
    const seen = await follow(stub(), runId);
    const last = seen.at(-1)!.seq;
    expect(await page(stub(), runId, `?after=${last + 50}`)).toEqual({
      events: [],
      next: last + 50,
      finished: true,
    });
  });

  it('takes an after up to the largest seq and refuses one above it', async () => {
    const runId = await start(stub());
    await stub().release();
    await follow(stub(), runId);
    expect(await page(stub(), runId, '?after=9007199254740991')).toMatchObject({
      events: [],
      finished: true,
    });
    expectError(
      await events(stub(), runId, '?after=9007199254740992'),
      400,
      'bad_request',
    );
  });

  it.each(['20261024-0412-99999', 'not-a-run-id'])(
    'is not_found for the run %s',
    async (runId) => {
      expectError(await events(stub(), runId), 404, 'not_found');
    },
  );

  it('checks the query before the run', async () => {
    const reply = await events(stub(), '20261024-0412-99999', '?wait=99');
    expectError(reply, 400, 'bad_request');
  });

  it('asks for the token, its own Host and Origin, and a GET', async () => {
    const runId = await start(stub());
    await expectGuardedGet(stub(), `/api/runs/${runId}/events`);
  });
});

describe('GET /api/runs/{id}/events of a run that halts', () => {
  const stub = useStub({ root: 'blocked', hold: true });

  it('ends with the blocked stage and a halted run', async () => {
    const runId = await start(stub());
    await stub().release();
    const seen = await follow(stub(), runId);
    expect(seen.slice(-2)).toMatchObject([
      { type: 'stage_state', stage: 'review', status: 'blocked' },
      { type: 'run_finished', status: 'halted', exit_code: 1 },
    ]);
  });
});
