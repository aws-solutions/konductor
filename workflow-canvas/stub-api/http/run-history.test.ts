// SPDX-License-Identifier: Apache-2.0
/** Calls GET /api/runs over HTTP; time is a fake clock. */
import { describe, expect, it } from 'vitest';
import { MAX_GOAL_CHARS } from '../core/contract.ts';
import { DEFAULT_STAGE_MS } from '../core/runs.ts';
import { SAMPLE_FILES } from '../core/sample.ts';
import { expectContract, expectError } from '../test-support/contract.ts';
import { expectGuardedGet } from '../test-support/guarded.ts';
import { useStub, type TestStub } from '../test-support/harness.ts';
import { MAX_RUNS } from './queries.ts';

const RUNS = '/api/runs';

interface Row {
  run_id: string;
  started_at: string;
  finished_at: string | null;
  harness: string;
  status: string;
  goal: string;
  goal_truncated: boolean;
}

// Starts a run and lets it pass, so the next one may start.
async function runToEnd(stub: TestStub, goal: string): Promise<string> {
  const reply = await stub.client.post('/api/run', { params: { goal } });
  stub.clock.advance(2 * DEFAULT_STAGE_MS);
  return (reply.body as { run_id: string }).run_id;
}

async function rows(stub: TestStub, query = ''): Promise<Row[]> {
  const reply = await stub.client.get(`${RUNS}${query}`);
  expectContract(reply, 'GET', RUNS);
  expect(reply.status).toBe(200);
  return (reply.body as { runs: Row[] }).runs;
}

describe('GET /api/runs', () => {
  const stub = useStub();

  it('is empty before the first run', async () => {
    expect(await rows(stub())).toEqual([]);
  });

  it('lists the runs it played, newest first, each with its goal', async () => {
    const first = await runToEnd(stub(), 'Add a greeting');
    const second = await runToEnd(stub(), 'Add a changelog line');
    expect(await rows(stub())).toEqual([
      {
        run_id: second,
        started_at: '2026-10-24T04:12:11Z',
        finished_at: '2026-10-24T04:12:17Z',
        harness: 'kiro-cli',
        status: 'passed',
        goal: 'Add a changelog line',
        goal_truncated: false,
      },
      {
        run_id: first,
        started_at: '2026-10-24T04:12:05Z',
        finished_at: '2026-10-24T04:12:11Z',
        harness: 'kiro-cli',
        status: 'passed',
        goal: 'Add a greeting',
        goal_truncated: false,
      },
    ]);
  });

  it('carries a goal of the full limit whole, in code points', async () => {
    const goal = '😀'.repeat(MAX_GOAL_CHARS);
    await stub().client.post('/api/run', { params: { goal } });
    expect(await rows(stub())).toMatchObject([{ goal, goal_truncated: false }]);
  });

  it('lists the active run as running', async () => {
    await stub().client.post('/api/run', { params: { goal: 'Say hi' } });
    expect((await rows(stub()))[0]?.status).toBe('running');
  });

  it('returns at most limit runs', async () => {
    await runToEnd(stub(), 'One');
    await runToEnd(stub(), 'Two');
    const listed = await rows(stub(), '?limit=1');
    expect(listed.map((row) => row.goal)).toEqual(['Two']);
  });

  it.each([
    ['a limit of 0', '?limit=0'],
    [`a limit over ${MAX_RUNS}`, `?limit=${MAX_RUNS + 1}`],
    ['a limit that is not a number', '?limit=all'],
    ['a limit given twice', '?limit=1&limit=1'],
  ])('is a bad request with %s', async (_, query) => {
    const reply = await stub().client.get(`${RUNS}${query}`);
    expectContract(reply, 'GET', RUNS);
    expectError(reply, 400, 'bad_request');
  });

  it(`accepts a limit of ${MAX_RUNS}`, async () => {
    expect(await rows(stub(), `?limit=${MAX_RUNS}`)).toEqual([]);
  });

  it('asks for the token, its own Host and Origin, and a GET', async () => {
    await expectGuardedGet(stub(), RUNS);
  });
});

describe('GET /api/runs in a busy workspace whose default goal is empty', () => {
  const text = (SAMPLE_FILES['busy'] ?? '').replace(
    'default: Add a greeting to the README',
    "default: ''",
  );
  const stub = useStub({ root: 'busy', files: { busy: text } });

  it('lists the other run with an empty goal, not cut', async () => {
    expect(await rows(stub())).toMatchObject([
      { status: 'running', goal: '', goal_truncated: false },
    ]);
  });
});

describe('GET /api/runs with a run that another program started', () => {
  const stub = useStub({ root: 'busy' });

  it('lists that run before any start, and it is the run a start is refused for', async () => {
    const listed = await rows(stub());
    expect(listed).toMatchObject([
      { status: 'running', goal: 'Add a greeting to the README' },
    ]);
    const runId = listed[0]?.run_id;

    const started = await stub().client.post('/api/run', {
      params: { goal: 'Mine' },
    });
    expectError(started, 409, 'already_running');
    expect(started.body).toMatchObject({ run_id: runId });

    const read = await stub().client.get(`/api/runs/${runId}`);
    expectContract(read, 'GET', '/api/runs/{id}');
    expect(read.body).toMatchObject({
      run: { run_id: runId, status: 'running' },
    });
    expect(await rows(stub())).toHaveLength(1);
  });
});

// The first stage of the run waits until `release()`, so which rows are
// running does not depend on how fast the harness is.
describe('GET /api/runs, finished_at and harness', () => {
  const stub = useStub({ hold: true });
  const MOST_POLLS = 200;

  interface Ends {
    finished_at: string | null;
    harness: string;
  }

  async function endsOf(runId: string): Promise<Ends> {
    const reply = await stub().client.get(`/api/runs/${runId}`);
    return (reply.body as { run: Ends }).run;
  }

  // Lets the run end: the stub when its clock moves, the real server when the
  // harness goes on.
  async function untilPassed(runId: string): Promise<void> {
    for (let poll = 0; poll < MOST_POLLS; poll++) {
      stub().clock.advance(DEFAULT_STAGE_MS);
      const [row] = await rows(stub());
      if (row?.run_id === runId && row.status === 'passed') return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`the run did not pass in ${MOST_POLLS} polls`);
  }

  it('gives a run the finished_at and harness that getRun gives, while it runs and after', async () => {
    const started = await stub().client.post('/api/run', {
      params: { goal: 'Add a greeting' },
    });
    const runId = (started.body as { run_id: string }).run_id;

    const [running] = await rows(stub());
    expect(running).toMatchObject({ run_id: runId, status: 'running' });
    expect(running?.finished_at).toBeNull();
    expect(running?.harness).toBe((await endsOf(runId)).harness);

    await stub().release();
    await untilPassed(runId);
    const [passed] = await rows(stub());
    const read = await endsOf(runId);
    expect(passed?.finished_at).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
    );
    expect(passed?.finished_at).toBe(read.finished_at);
    expect(passed?.harness).toBe(read.harness);
  });
});
