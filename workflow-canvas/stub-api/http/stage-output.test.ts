// SPDX-License-Identifier: Apache-2.0
/**
 * Calls GET /api/runs/{id}/stages/{stage}/output over HTTP. The checks hold
 * for any text a stage keeps, so they read the whole file first and compare
 * each partial read with it. Against the real server the first stage of each
 * run is held on a pipe until `release()`.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_STAGE_MS } from '../core/runs.ts';
import { expectContract, expectError } from '../test-support/contract.ts';
import { expectGuardedGet } from '../test-support/guarded.ts';
import { useStub, type TestStub } from '../test-support/harness.ts';

const PATH = '/api/runs/{id}/stages/{stage}/output';
const GOAL = { params: { goal: 'Add a greeting to the README' } };

interface Output {
  size: number;
  next_offset: number;
  records: { kind: string; text: string }[];
  finished: boolean;
}

async function startRun(stub: TestStub): Promise<string> {
  const reply = await stub.client.post('/api/run', GOAL);
  expect(reply.status).toBe(202);
  return (reply.body as { run_id: string }).run_id;
}

async function finishedRun(stub: TestStub): Promise<string> {
  const runId = await startRun(stub);
  await stub.release();
  // Past the last stage of either workflow here, so the run has ended.
  stub.clock.advance(3 * DEFAULT_STAGE_MS);
  return runId;
}

function outputPath(runId: string, stage: string, query = ''): string {
  return `/api/runs/${runId}/stages/${stage}/output${query}`;
}

async function read(stub: TestStub, path: string) {
  const reply = await stub.client.get(path);
  expectContract(reply, 'GET', PATH);
  return reply;
}

async function readOk(stub: TestStub, path: string): Promise<Output> {
  const reply = await read(stub, path);
  expect(reply.status).toBe(200);
  return reply.body as Output;
}

function lineBytes(record: { kind: string; text: string }): number {
  return new TextEncoder().encode(`${JSON.stringify(record)}\n`).length;
}

describe('GET /api/runs/{id}/stages/{stage}/output', () => {
  const stub = useStub({ hold: true });

  it('reads the whole output of a stage that passed, up to its size', async () => {
    const runId = await finishedRun(stub());
    const whole = await readOk(stub(), outputPath(runId, 'draft'));
    expect(whole.records.length).toBeGreaterThan(0);
    expect(whole.records.map((r) => r.kind)).toContain('final');
    expect(whole.next_offset).toBe(whole.size);
    expect(whole.records.reduce((sum, r) => sum + lineBytes(r), 0)).toBe(
      whole.size,
    );
    expect(whole.finished).toBe(true);
  });

  it('starts the output with the prompt records of the stage, before any other kind', async () => {
    const runId = await finishedRun(stub());
    const { records } = await readOk(stub(), outputPath(runId, 'draft'));
    const kinds = records.map((r) => r.kind);
    const prompts = kinds.filter((kind) => kind === 'prompt').length;
    expect(prompts).toBeGreaterThan(0);
    expect(kinds.slice(0, prompts)).toEqual(Array(prompts).fill('prompt'));
    expect(records[0]!.text).toContain('draft');
  });

  it('reads an offset past the end as the end', async () => {
    const runId = await finishedRun(stub());
    const past = await readOk(
      stub(),
      outputPath(runId, 'draft', '?offset=999999'),
    );
    expect(past.records).toEqual([]);
    expect(past.next_offset).toBe(past.size);
  });

  it('is a 404 no_output for a stage whose session has not ended', async () => {
    const runId = await startRun(stub());
    expectError(
      await read(stub(), outputPath(runId, 'review')),
      404,
      'no_output',
    );
    await stub().release();
  });

  it('is a 404 not_found for an unknown run, a malformed id and an unknown stage', async () => {
    const runId = await finishedRun(stub());
    for (const path of [
      outputPath('20261024-0412-zzzzz', 'draft'),
      outputPath('not-a-run-id', 'draft'),
      outputPath(runId, 'deploy'),
      outputPath(runId, '__proto__'),
    ]) {
      expectError(await read(stub(), path), 404, 'not_found');
    }
  });

  it('is a 404 not_found for a stage name that holds .. or an encoded slash', async () => {
    const runId = await finishedRun(stub());
    for (const stage of [
      '..',
      '%2E%2E',
      'draft%2F..',
      '..%2Fdraft',
      '%2Fdraft',
    ]) {
      expectError(
        await read(stub(), outputPath(runId, stage)),
        404,
        'not_found',
      );
    }
  });

  it('takes an offset up to the largest whole number a JSON client reads exactly', async () => {
    const runId = await finishedRun(stub());
    const largest = await readOk(
      stub(),
      outputPath(runId, 'draft', '?offset=9007199254740991'),
    );
    expect(largest.records).toEqual([]);
    expect(largest.next_offset).toBe(largest.size);
  });

  it.each([
    ['?offset=9007199254740992'],
    ['?offset=-1'],
    ['?offset=01'],
    ['?offset=0&offset=0'],
    ['?limit=0'],
    ['?limit=262145'],
    ['?limit=1&limit=2'],
  ])('is a 400 bad_request for %s', async (query) => {
    const runId = await finishedRun(stub());
    expectError(
      await read(stub(), outputPath(runId, 'draft', query)),
      400,
      'bad_request',
    );
  });

  it('asks for the token, its own Host and Origin, and a GET', async () => {
    const runId = await finishedRun(stub());
    await expectGuardedGet(stub(), outputPath(runId, 'draft'));
  });
});

describe('GET /api/runs/{id}/stages/{stage}/output of a blocked stage', () => {
  const stub = useStub({ root: 'blocked', hold: true });

  it('has more than one record to read', async () => {
    const runId = await finishedRun(stub());
    const whole = await readOk(stub(), outputPath(runId, 'review'));
    expect(whole.records.length).toBeGreaterThan(1);
    expect(whole.finished).toBe(true);
  });

  it('reads one whole record at a time with a limit of 1, and the reads add up to the whole', async () => {
    const runId = await finishedRun(stub());
    const whole = await readOk(stub(), outputPath(runId, 'review'));
    const seen: Output['records'] = [];
    let offset = 0;
    while (offset < whole.size) {
      const part = await readOk(
        stub(),
        outputPath(runId, 'review', `?offset=${offset}&limit=1`),
      );
      expect(part.records).toHaveLength(1);
      seen.push(...part.records);
      offset = part.next_offset;
    }
    expect(seen).toEqual(whole.records);
  });

  it('moves an offset inside a record to the start of the next one', async () => {
    const runId = await finishedRun(stub());
    const whole = await readOk(stub(), outputPath(runId, 'review'));
    const first = lineBytes(whole.records[0]!);
    const inside = await readOk(
      stub(),
      outputPath(runId, 'review', '?offset=1'),
    );
    expect(inside.records).toEqual(whole.records.slice(1));
    const after = await readOk(
      stub(),
      outputPath(runId, 'review', `?offset=${first}`),
    );
    expect(after).toEqual(inside);
  });
});
