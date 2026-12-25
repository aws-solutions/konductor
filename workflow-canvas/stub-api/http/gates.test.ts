// SPDX-License-Identifier: Apache-2.0
/**
 * A gate over HTTP: a run that waits for a person, the answer route and its codes, what `getRun`, `getRunEvents` and
 * `listRuns` show while a stage waits, a rejected review that repeats, and a wait that ends at 60 minutes or at a stop.
 */
import { describe, expect, it } from 'vitest';
import { STAGE_FIELDS } from '../core/fields.ts';
import { DEFAULT_STAGE_MS } from '../core/runs.ts';
import { GATED_WORKFLOW, SAMPLE_FILES } from '../core/sample.ts';
import type { Run, RunEvent } from '../core/model.ts';
import { expectContract, expectError } from '../test-support/contract.ts';
import { useStub, type TestStub } from '../test-support/harness.ts';

const REVIEW = `format: konductor/1
name: gate
version: 0.1.0
intent:
  outcome: Get the change approved.
stages:
  - name: write
    agent: k-developer
  - name: approve
    outcome: The change is read.
    human_review: Read the change and decide.
    outputs: { note: NOTE.md }
  - name: ship
    agent: k-developer
`;

const INPUT = `format: konductor/1
name: gate
version: 0.1.0
intent:
  outcome: Learn the scope.
stages:
  - name: scope
    human_input: Which part should it touch?
    outputs: { area: SCOPE.md, limit: LIMIT.md }
  - name: write
    agent: k-developer
`;

const LOOP = `format: konductor/1
name: gate
version: 0.1.0
intent:
  outcome: Write a feature and get it approved.
stages:
  - name: write
    agent: k-developer
  - name: approve
    human_review: Read it and decide.
    on_fail: write
    max_iterations: 2
  - name: ship
    agent: k-developer
`;

const GOAL = { params: { goal: 'Write the feature' } };
const RUN = '/api/runs/{id}';
const ANSWER = '/api/runs/{id}/stages/{stage}/answer';
const HOUR = 3_600_000;

function options(text: string) {
  return { files: { gate: text }, root: 'gate', build: '5' as const };
}

async function start(stub: TestStub): Promise<string> {
  const started = await stub.client.post('/api/run', GOAL);
  expect(started.status).toBe(202);
  return (started.body as { run_id: string }).run_id;
}

async function runOf(stub: TestStub, runId: string): Promise<Run> {
  const reply = await stub.client.get(`/api/runs/${runId}`);
  expectContract(reply, 'GET', RUN);
  return (reply.body as { run: Run }).run;
}

async function eventsOf(stub: TestStub, runId: string): Promise<RunEvent[]> {
  const reply = await stub.client.get(`/api/runs/${runId}/events`);
  return (reply.body as { events: RunEvent[] }).events;
}

function answer(stub: TestStub, runId: string, stage: string, body: unknown) {
  return stub.client.post(`/api/runs/${runId}/stages/${stage}/answer`, body);
}

// Starts a run and moves it to the moment its first gate waits.
async function waiting(stub: TestStub): Promise<string> {
  const runId = await start(stub);
  stub.clock.advance(DEFAULT_STAGE_MS);
  return runId;
}

describe('a gate that waits', () => {
  const stub = useStub(options(REVIEW));

  it('shows the run and the stage as waiting, with what the form draws from', async () => {
    const runId = await waiting(stub());
    const run = await runOf(stub(), runId);
    expect(run.status).toBe('waiting');
    expect(run.exit_code).toBeNull();
    expect(run.stages['write']).toMatchObject({
      kind: 'agent',
      status: 'passed',
    });
    expect(run.stages['approve']).toEqual({
      kind: 'human_review',
      status: 'waiting',
      outputs: [],
      wait_ends_at: expect.stringMatching(/Z$/),
      answer_open: true,
      instruction: 'Read the change and decide.',
      outcome: 'The change is read.',
      note_path: 'NOTE.md',
    });
    expect(run.stages['ship']).toMatchObject({
      kind: 'agent',
      status: 'pending',
    });
  });

  it('logs waiting with the end of the wait, and no console line', async () => {
    const runId = await waiting(stub());
    const events = await eventsOf(stub(), runId);
    const waits = events.filter(
      (event) => event.type === 'stage_state' && event.stage === 'approve',
    );
    expect(waits).toEqual([
      expect.objectContaining({
        status: 'waiting',
        wait_ends_at: expect.any(String),
      }),
    ]);
    expect(
      events.some(
        (event) => event.type === 'console' && event.stage === 'approve',
      ),
    ).toBe(false);
  });

  it('lists the run as waiting', async () => {
    await waiting(stub());
    const reply = await stub().client.get('/api/runs');
    expectContract(reply, 'GET', '/api/runs');
    const runs = (reply.body as { runs: { status: string }[] }).runs;
    expect(runs[0]?.status).toBe('waiting');
  });

  it('keeps no record of a session, so its output is 404 no_output', async () => {
    const runId = await waiting(stub());
    const reply = await stub().client.get(
      `/api/runs/${runId}/stages/approve/output`,
    );
    expectError(reply, 404, 'no_output');
  });

  it('takes no typed message for a waiting run: the run is not running', async () => {
    const runId = await waiting(stub());
    const reply = await stub().client.post(
      `/api/runs/${runId}/stages/approve/input`,
      { text: 'Hello.' },
    );
    expectError(reply, 409, 'not_running');
  });

  it('takes approve, passes the gate, and goes on to the next stage', async () => {
    const runId = await waiting(stub());
    const reply = await answer(stub(), runId, 'approve', {
      decision: 'approve',
      note: 'Looks right to me.',
    });
    expectContract(reply, 'POST', ANSWER);
    expect(reply.status).toBe(200);
    const run = (reply.body as { run: Run }).run;
    expect(run.stages['approve']).toMatchObject({
      status: 'passed',
      wait_ends_at: expect.any(String),
    });
    expect(run.stages['approve']).not.toHaveProperty('answer_open');
    stub().clock.advance(DEFAULT_STAGE_MS);
    expect((await runOf(stub(), runId)).status).toBe('passed');
    const states = (await eventsOf(stub(), runId))
      .filter(
        (event) => event.type === 'stage_state' && event.stage === 'approve',
      )
      .map((event) => (event.type === 'stage_state' ? event.status : ''));
    expect(states).toEqual(['waiting', 'passed']);
  });

  it('never holds the text of an answer in the run, its events or its list', async () => {
    const runId = await waiting(stub());
    await answer(stub(), runId, 'approve', {
      decision: 'approve',
      note: 'CANARY-8c41d2',
    });
    stub().clock.advance(DEFAULT_STAGE_MS);
    const everything = JSON.stringify([
      await runOf(stub(), runId),
      await eventsOf(stub(), runId),
      (await stub().client.get('/api/runs')).body,
    ]);
    expect(everything).not.toContain('CANARY-8c41d2');
  });

  it('takes reject, blocks the gate with REJECTED, and halts the run', async () => {
    const runId = await waiting(stub());
    const reply = await answer(stub(), runId, 'approve', {
      decision: 'reject',
    });
    expect(reply.status).toBe(200);
    stub().clock.advance(DEFAULT_STAGE_MS);
    const run = await runOf(stub(), runId);
    expect(run.status).toBe('halted');
    expect(run.exit_code).toBe(1);
    expect(run.stages['approve']).toMatchObject({
      status: 'blocked',
      reason: 'REJECTED',
    });
    expect(run.stages['ship']).toMatchObject({ status: 'pending' });
  });

  it('says a rejected review was rejected by a person, in the run and in the event', async () => {
    const runId = await waiting(stub());
    await answer(stub(), runId, 'approve', { decision: 'reject' });
    const run = await runOf(stub(), runId);
    expect(run.stages['approve']?.detail).toBe('Rejected by a person.');
    const blocked = (await eventsOf(stub(), runId)).find(
      (event) =>
        event.type === 'stage_state' &&
        event.stage === 'approve' &&
        event.status === 'blocked',
    );
    expect(blocked).toMatchObject({
      reason: 'REJECTED',
      detail: 'Rejected by a person.',
    });
  });

  it('ends at 60 minutes with TIMEOUT when nobody answers', async () => {
    const runId = await waiting(stub());
    stub().clock.advance(HOUR - 1000);
    expect((await runOf(stub(), runId)).status).toBe('waiting');
    stub().clock.advance(2000);
    const run = await runOf(stub(), runId);
    expect(run.status).toBe('halted');
    expect(run.stages['approve']).toMatchObject({
      status: 'blocked',
      reason: 'TIMEOUT',
    });
    const reply = await answer(stub(), runId, 'approve', {
      decision: 'approve',
    });
    expectError(reply, 409, 'not_waiting');
  });

  it('is ended by a stop, and a stop reads the waiting run as running', async () => {
    const runId = await waiting(stub());
    const stopped = await stub().client.post(`/api/runs/${runId}/stop`, {});
    expect(stopped.status).toBe(202);
    // The server ends the wait at its next look, which moving time waits for.
    stub().clock.advance(DEFAULT_STAGE_MS);
    const run = await runOf(stub(), runId);
    expect(run.status).toBe('halted');
    expect(run.stages['approve']).toMatchObject({
      status: 'blocked',
      reason: 'STOPPED',
    });
    const states = (await eventsOf(stub(), runId))
      .filter(
        (event) => event.type === 'stage_state' && event.stage === 'approve',
      )
      .map((event) => (event.type === 'stage_state' ? event.status : ''));
    expect(states).toEqual(['waiting', 'blocked']);
    const late = await answer(stub(), runId, 'approve', {
      decision: 'approve',
    });
    expectError(late, 409, 'not_waiting');
  });

  it('is resumed by a halted run with the gate asked again and a stage before it kept', async () => {
    const runId = await waiting(stub());
    await answer(stub(), runId, 'approve', { decision: 'reject' });
    stub().clock.advance(DEFAULT_STAGE_MS);
    const resumed = await stub().client.post(`/api/runs/${runId}/resume`, {});
    expect(resumed.status).toBe(202);
    const newId = (resumed.body as { run_id: string }).run_id;
    // The new run starts at the gate, which asks at once on the stub and in a moment on the real server.
    stub().clock.advance(DEFAULT_STAGE_MS);
    const run = await runOf(stub(), newId);
    expect(run.stages['write']).toMatchObject({ status: 'passed' });
    expect(run.stages['write']).not.toHaveProperty('wait_ends_at');
    expect(run.stages['approve']).toMatchObject({ status: 'waiting' });
  });

  it('is not halted for a resume, and a resume reads it as the active run', async () => {
    const halted = await waiting(stub());
    await answer(stub(), halted, 'approve', { decision: 'reject' });
    const runId = await waiting(stub());
    const own = await stub().client.post(`/api/runs/${runId}/resume`, {});
    expectError(own, 409, 'cannot_resume');
    expect(own.body).toMatchObject({ reason: 'not_halted' });
    const other = await stub().client.post(`/api/runs/${halted}/resume`, {});
    expectError(other, 409, 'already_running');
    expect(other.body).toMatchObject({ run_id: runId });
  });
});

describe('the answer route', () => {
  const stub = useStub(options(REVIEW));

  it('is 404 for a run or a stage that is not there', async () => {
    const runId = await waiting(stub());
    expectError(
      await answer(stub(), '20260101-0000-zzzzz', 'approve', {
        decision: 'approve',
      }),
      404,
      'not_found',
    );
    expectError(
      await answer(stub(), runId, 'nope', { decision: 'approve' }),
      404,
      'not_found',
    );
  });

  it('is 409 not_waiting for a stage that is not a gate or has not started', async () => {
    const runId = await waiting(stub());
    expectError(
      await answer(stub(), runId, 'write', { decision: 'approve' }),
      409,
      'not_waiting',
    );
    expectError(
      await answer(stub(), runId, 'ship', { decision: 'approve' }),
      409,
      'not_waiting',
    );
  });

  it('is 400 for a body with neither shape, both, an unknown key or a wrong type', async () => {
    const runId = await waiting(stub());
    for (const body of [
      {},
      { decision: 'approve', answers: { a: 'b' } },
      { decision: 'approve', extra: 1 },
      { decision: 1 },
      { answers: [] },
      [],
    ]) {
      const reply = await answer(stub(), runId, 'approve', body);
      expectError(reply, 400, 'bad_request');
    }
  });

  it('is 400, not 422, for a text with a lone surrogate, as the parser of the real server refuses it', async () => {
    const runId = await waiting(stub());
    const reply = await answer(stub(), runId, 'approve', {
      decision: 'approve',
      note: 'lone \ud800 surrogate',
    });
    expectError(reply, 400, 'bad_request');
  });

  it('is 400 for the shape of the other kind of gate, and keeps waiting', async () => {
    const runId = await waiting(stub());
    const reply = await answer(stub(), runId, 'approve', {
      answers: { area: 'x' },
    });
    expectError(reply, 400, 'bad_request');
    expect((await runOf(stub(), runId)).stages['approve']?.status).toBe(
      'waiting',
    );
  });

  it('is 422 bad_answer for a decision, a character or a note it refuses, and says nothing of the text', async () => {
    const runId = await waiting(stub());
    for (const body of [
      { decision: 'maybe' },
      { decision: 'approve', note: 'bad\u001b[31m' },
      { decision: 'approve', note: 'a\u202eb' },
      { decision: 'approve', note: 'x'.repeat(2049) },
    ]) {
      const reply = await answer(stub(), runId, 'approve', body);
      expectError(reply, 422, 'bad_answer');
      expect(JSON.stringify(reply.body)).not.toContain('\u001b');
    }
    expect((await runOf(stub(), runId)).stages['approve']?.status).toBe(
      'waiting',
    );
    const good = await answer(stub(), runId, 'approve', {
      decision: 'approve',
      note: 'tab\tand line\nfeed and a joiner\u200d are fine',
    });
    expect(good.status).toBe(200);
  });

  it('is 413 for a body over 256 KiB, which is read no further, and keeps waiting', async () => {
    const runId = await waiting(stub());
    const reply = await answer(stub(), runId, 'approve', {
      decision: 'approve',
      note: 'x'.repeat(300 * 1024),
    });
    expectError(reply, 413, 'too_large');
    expect((await runOf(stub(), runId)).stages['approve']?.status).toBe(
      'waiting',
    );
  });

  it('asks for the token, its own Host and Origin, and a POST', async () => {
    const runId = await waiting(stub());
    const path = `/api/runs/${runId}/stages/approve/answer`;
    const { client, stub: server } = stub();
    const body = { decision: 'approve' };
    expectError(
      await client.post(path, body, { headers: { authorization: undefined } }),
      401,
      'unauthorized',
    );
    expectError(
      await client.post(path, body, {
        headers: { host: `example.com:${server.port}` },
      }),
      403,
      'forbidden_host',
    );
    expectError(
      await client.post(path, body, {
        headers: { origin: 'http://example.com' },
      }),
      403,
      'forbidden_origin',
    );
    const get = await client.get(path);
    expectError(get, 405, 'method_not_allowed');
    expect(get.headers['allow']).toBe('POST');
    // None of the refused calls answered the gate.
    expect((await runOf(stub(), runId)).stages['approve']?.status).toBe(
      'waiting',
    );
  });
});

describe('a human_input gate', () => {
  const stub = useStub(options(INPUT));

  it('shows its questions in file order, and takes one text for each', async () => {
    const runId = await waiting(stub());
    const run = await runOf(stub(), runId);
    expect(run.status).toBe('waiting');
    expect(run.stages['scope']).toMatchObject({
      kind: 'human_input',
      status: 'waiting',
      instruction: 'Which part should it touch?',
      questions: [
        { name: 'area', path: 'SCOPE.md' },
        { name: 'limit', path: 'LIMIT.md' },
      ],
    });
    expect(run.stages['scope']).not.toHaveProperty('note_path');
    const reply = await answer(stub(), runId, 'scope', {
      answers: { area: 'the cli', limit: 'one day' },
    });
    expectContract(reply, 'POST', ANSWER);
    expect(reply.status).toBe(200);
    stub().clock.advance(DEFAULT_STAGE_MS);
    expect((await runOf(stub(), runId)).status).toBe('passed');
  });

  it('is 404 and then 422 for an answers map that holds no question, as the order of the checks says', async () => {
    const runId = await waiting(stub());
    expectError(
      await answer(stub(), '20260101-0000-zzzzz', 'scope', { answers: {} }),
      404,
      'not_found',
    );
    expectError(
      await answer(stub(), runId, 'scope', { answers: {} }),
      422,
      'bad_answer',
    );
  });

  it('is 422 for a missing question, an unknown one and a refused text', async () => {
    const runId = await waiting(stub());
    for (const body of [
      { answers: { area: 'the cli' } },
      { answers: { area: 'a', limit: 'b', extra: 'c' } },
      { answers: { area: 'a', other: 'b' } },
      { answers: { area: 'a', limit: 'bad\u0007' } },
    ]) {
      expectError(
        await answer(stub(), runId, 'scope', body),
        422,
        'bad_answer',
      );
    }
    expectError(
      await answer(stub(), runId, 'scope', { decision: 'approve' }),
      400,
      'bad_request',
    );
  });
});

describe('a rejected review in a loop', () => {
  const stub = useStub(options(LOOP));

  it('is 422 for a note on a review that has no note path, and the review keeps waiting', async () => {
    const runId = await start(stub());
    stub().clock.advance(DEFAULT_STAGE_MS);
    expectError(
      await answer(stub(), runId, 'approve', {
        decision: 'approve',
        note: 'x',
      }),
      422,
      'bad_answer',
    );
    expect((await runOf(stub(), runId)).stages['approve']?.status).toBe(
      'waiting',
    );
  });

  it('repeats the body with loop_repeat and a pass list, and passes on the next approve', async () => {
    const runId = await start(stub());
    stub().clock.advance(DEFAULT_STAGE_MS);
    expect((await runOf(stub(), runId)).status).toBe('waiting');
    await answer(stub(), runId, 'approve', { decision: 'reject' });
    // The body goes again: `write` runs, and then the review asks again.
    stub().clock.advance(DEFAULT_STAGE_MS);
    const second = await runOf(stub(), runId);
    expect(second.status).toBe('waiting');
    expect(second.stages['approve']).toMatchObject({
      status: 'waiting',
      iteration: 2,
      passes: [
        {
          iteration: 1,
          status: 'blocked',
          reason: 'REJECTED',
          detail: 'Rejected by a person.',
        },
      ],
    });
    expect(second.stages['approve']?.instruction).toBe('Read it and decide.');
    const repeats = (await eventsOf(stub(), runId)).filter(
      (event) => event.type === 'loop_repeat',
    );
    expect(repeats).toEqual([
      expect.objectContaining({
        entry: 'write',
        tail: 'approve',
        iteration: 2,
        reason: 'REJECTED',
      }),
    ]);
    await answer(stub(), runId, 'approve', { decision: 'approve' });
    stub().clock.advance(DEFAULT_STAGE_MS);
    expect((await runOf(stub(), runId)).status).toBe('passed');
  });

  it('is LOOP_EXHAUSTED when the last pass is rejected', async () => {
    const runId = await start(stub());
    stub().clock.advance(DEFAULT_STAGE_MS);
    await answer(stub(), runId, 'approve', { decision: 'reject' });
    stub().clock.advance(DEFAULT_STAGE_MS);
    await answer(stub(), runId, 'approve', { decision: 'reject' });
    const run = await runOf(stub(), runId);
    expect(run.status).toBe('halted');
    expect(run.stages['approve']).toMatchObject({
      status: 'blocked',
      reason: 'LOOP_EXHAUSTED',
      iteration: 2,
    });
  });
});

describe('a gate in a run that another program started', () => {
  const stub = useStub({
    ...options(REVIEW.replace('  - name: write\n    agent: k-developer\n', '')),
    behavior: { busy: true },
  });

  it('is a waiting gate whose answer this server cannot take, and refuses the answer with 403 before 409', async () => {
    const started = await stub().client.post('/api/run', GOAL);
    expectError(started, 409, 'already_running');
    const runId = (started.body as { run_id: string }).run_id;
    const run = await runOf(stub(), runId);
    expect(run.stages['approve']).toMatchObject({
      kind: 'human_review',
      status: 'waiting',
      answer_open: false,
    });
    expectError(
      await answer(stub(), runId, 'approve', { decision: 'approve' }),
      403,
      'not_this_server',
    );
    expectError(
      await answer(stub(), runId, 'ship', { decision: 'approve' }),
      403,
      'not_this_server',
    );
  });
});

describe('a stub at slice 5 with the gated workflow of STUB_WORKFLOW=gated', () => {
  const stub = useStub({
    build: '5' as const,
    root: 'gated',
    files: { ...SAMPLE_FILES, gated: GATED_WORKFLOW },
  });

  it('runs it to the gate and takes the answer, as the README says', async () => {
    const runId = await start(stub());
    // The draft takes one stage time, and then the gate waits.
    stub().clock.advance(DEFAULT_STAGE_MS);
    const run = await runOf(stub(), runId);
    expect(run.status).toBe('waiting');
    expect(run.stages['approve']).toMatchObject({
      kind: 'human_review',
      answer_open: true,
      note_path: 'REVIEW-NOTES.md',
    });
    const reply = await answer(stub(), runId, 'approve', {
      decision: 'approve',
    });
    expect(reply.status).toBe(200);
    stub().clock.advance(DEFAULT_STAGE_MS);
    expect((await runOf(stub(), runId)).status).toBe('passed');
  });
});

describe('a gate that a resume keeps', () => {
  // `ship` is blocked, so the run halts after the gate passed, and a resume starts at `ship`.
  const stub = useStub({
    ...options(REVIEW),
    behavior: { blocks: { stage: 2, reason: 'RESULT_FAILURE' } },
  });

  it('is passed in the new run with no wait and no event but passed', async () => {
    const runId = await waiting(stub());
    await answer(stub(), runId, 'approve', { decision: 'approve' });
    stub().clock.advance(DEFAULT_STAGE_MS);
    const old = await runOf(stub(), runId);
    expect(old.status).toBe('halted');
    expect(old.stages['approve']?.wait_ends_at).toEqual(expect.any(String));

    const resumed = await stub().client.post(`/api/runs/${runId}/resume`, {});
    expect(resumed.status).toBe(202);
    const newId = (resumed.body as { run_id: string }).run_id;
    const run = await runOf(stub(), newId);
    expect(run.stages['approve']).toMatchObject({
      kind: 'human_review',
      status: 'passed',
    });
    expect(run.stages['approve']).not.toHaveProperty('wait_ends_at');
    const states = (await eventsOf(stub(), newId))
      .filter(
        (event) => event.type === 'stage_state' && event.stage === 'approve',
      )
      .map((event) => (event.type === 'stage_state' ? event.status : ''));
    expect(states).toEqual(['passed']);
  });
});

describe('GET /api/workflow of a stub that reads slice 5', () => {
  const stub = useStub(options(REVIEW));

  it('reports the keys of both gate kinds, which a build below slice 5 leaves out', async () => {
    const reply = await stub().client.get('/api/workflow');
    expectContract(reply, 'GET', '/api/workflow');
    const fields = (reply.body as { stage_fields: Record<string, unknown[]> })
      .stage_fields;
    expect(Object.keys(fields)).toEqual([
      'agent',
      'human_review',
      'human_input',
    ]);
    expect(fields).toEqual(STAGE_FIELDS);
  });
});

describe('PUT /api/workflow of a gate', () => {
  const stub = useStub(options(REVIEW));

  it('saves a gate file and reads it back byte for byte, the instruction under the key of its kind', async () => {
    const before = await stub().client.get('/api/workflow');
    const { hash } = before.body as { hash: string };
    // The instruction and the note path as the Designer writes them, with a comment between the stages.
    const text = REVIEW.replace(
      '    human_review: Read the change and decide.\n',
      '    # A person reads it.\n    human_review: Read the change, then decide.\n',
    ).replace('outputs: { note: NOTE.md }', 'outputs: { note: docs/NOTE.md }');
    const saved = await stub().client.put('/api/workflow', {
      text,
      base_hash: hash,
    });
    expect(saved.status).toBe(200);
    const read = await stub().client.get('/api/workflow');
    expect(read.status).toBe(200);
    const document = read.body as {
      text: string;
      view: {
        stages: {
          name: string;
          kind: string;
          human_review?: string;
          outputs?: Record<string, string>;
        }[];
      };
    };
    expect(document.text).toBe(text);
    const gate = document.view.stages.find((stage) => stage.name === 'approve');
    expect(gate).toMatchObject({
      kind: 'human_review',
      human_review: 'Read the change, then decide.',
      outputs: { note: 'docs/NOTE.md' },
    });
  });
});
