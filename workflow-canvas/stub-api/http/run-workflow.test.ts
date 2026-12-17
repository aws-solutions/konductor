// SPDX-License-Identifier: Apache-2.0
/**
 * Calls GET /api/runs/{id}/workflow over HTTP. Against the real server the
 * first stage of each run is held on a pipe until `release()`, so the run is
 * open while its file is edited and no test depends on timing.
 */
import { describe, expect, it } from 'vitest';
import { expectContract, expectError } from '../test-support/contract.ts';
import { expectGuardedGet } from '../test-support/guarded.ts';
import { useStub, type TestStub } from '../test-support/harness.ts';

const PATH = '/api/runs/{id}/workflow';
const GOAL = { params: { goal: 'Add a greeting to the README' } };

interface Loaded {
  text: string;
  hash: string;
}

async function loaded(stub: TestStub): Promise<Loaded> {
  const reply = await stub.client.get('/api/workflow');
  return reply.body as Loaded;
}

async function startRun(stub: TestStub): Promise<string> {
  const reply = await stub.client.post('/api/run', GOAL);
  expect(reply.status).toBe(202);
  return (reply.body as { run_id: string }).run_id;
}

async function readCopy(stub: TestStub, runId: string) {
  const reply = await stub.client.get(`/api/runs/${runId}/workflow`);
  expectContract(reply, 'GET', PATH);
  return reply;
}

async function edit(stub: TestStub, text: string): Promise<void> {
  const { hash } = await loaded(stub);
  const saved = await stub.client.put('/api/workflow', {
    text,
    base_hash: hash,
  });
  expect(saved.status).toBe(200);
}

describe('GET /api/runs/{id}/workflow', () => {
  const stub = useStub({ hold: true });

  it('gives the text the run started from, unchanged while the file is as it was', async () => {
    const { text } = await loaded(stub());
    const runId = await startRun(stub());
    const reply = await readCopy(stub(), runId);
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ text, changed: false });
    await stub().release();
  });

  it('gives the old text with changed true after an edit, and false again when the text is put back', async () => {
    const { text } = await loaded(stub());
    const runId = await startRun(stub());
    await edit(stub(), `${text}# edited after the start\n`);
    const edited = await readCopy(stub(), runId);
    expect(edited.status).toBe(200);
    expect(edited.body).toEqual({ text, changed: true });
    await edit(stub(), text);
    const restored = await readCopy(stub(), runId);
    expect(restored.body).toEqual({ text, changed: false });
    await stub().release();
  });

  it('is a 404 not_found for a run that does not exist and for a malformed id', async () => {
    for (const id of ['20261024-0412-zzzzz', 'not-a-run-id']) {
      expectError(await readCopy(stub(), id), 404, 'not_found');
    }
  });

  it('asks for the token, its own Host and Origin, and a GET', async () => {
    const runId = await startRun(stub());
    await expectGuardedGet(stub(), `/api/runs/${runId}/workflow`);
    await stub().release();
  });
});

describe('GET /api/runs/{id}/workflow for a run that another program started', () => {
  const stub = useStub({ root: 'busy' });

  it('is a 404 workflow_not_kept, because that run left no copy', async () => {
    const listed = await stub().client.get('/api/runs');
    const runId = (listed.body as { runs: { run_id: string }[] }).runs[0]
      ?.run_id;
    expect(runId).toBeDefined();
    const reply = await readCopy(stub(), runId ?? '');
    expectError(reply, 404, 'workflow_not_kept');
  });
});
