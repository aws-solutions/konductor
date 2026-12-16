// SPDX-License-Identifier: Apache-2.0
/** Calls POST /api/run with the `library/<name>` of a Library entry, over HTTP. */
import { describe, expect, it } from 'vitest';
import { SAMPLE_FILES } from '../core/sample.ts';
import { expectContract, expectError } from '../test-support/contract.ts';
import {
  LAUNCH_CODE,
  useStub,
  type TestStub,
} from '../test-support/harness.ts';

const RUN = '/api/run';
const ENTRY = 'k-code-review-workflow';
const READY = `library/${ENTRY}`;
// A root of the entry's name, so that `listRuns` would list a Library run.
const ENTRY_FILES = {
  [ENTRY]: (SAMPLE_FILES['hello'] ?? '').replace(
    'name: hello',
    `name: ${ENTRY}`,
  ),
};

async function startLibrary(
  stub: TestStub,
  name: string,
  params: Record<string, string> = { goal: 'Review it' },
) {
  const reply = await stub.client.post(RUN, { name, params });
  expectContract(reply, 'POST', RUN);
  return reply;
}

describe('POST /api/run of a Library entry', () => {
  const stub = useStub();

  it('runs a ready entry from the text it ships with and leaves the root where it was', async () => {
    const started = await startLibrary(stub(), READY);
    expect(started.status).toBe(202);
    const { run_id: runId } = started.body as { run_id: string };

    const run = await stub().client.get(`/api/runs/${runId}`);
    expectContract(run, 'GET', '/api/runs/{id}');
    expect(run.body).toMatchObject({
      run: {
        workflow: 'k-code-review-workflow',
        params: { goal: 'Review it' },
      },
    });
    const entry = await stub().client.get(
      `/api/library/${encodeURIComponent(READY)}`,
    );
    const kept = await stub().client.get(`/api/runs/${runId}/workflow`);
    expectContract(kept, 'GET', '/api/runs/{id}/workflow');
    expect(kept.body).toEqual({
      text: (entry.body as { text: string }).text,
      changed: false,
    });
    const root = await stub().client.get('/api/workflow');
    expect(root.body).toMatchObject({ name: 'hello' });
  });

  it.each([
    ['library/k-code-cleanup', 422, 'not_available'],
    ['library/k-absent', 404, 'not_found'],
    ['library/', 400, 'bad_name'],
    ['library/K-plan', 400, 'bad_name'],
    ['library/k-plan/x', 400, 'bad_name'],
    ['k-code-review-workflow', 403, 'read_only_workflow'],
  ])('refuses %s and starts nothing', async (name, status, code) => {
    expectError(await startLibrary(stub(), name), status, code);
    const root = await stub().client.post(RUN, { params: { goal: 'Go' } });
    expect(root.status).toBe(202);
  });

  it('needs trust for an entry with a run check, under its library name', async () => {
    const refused = await startLibrary(stub(), 'library/k-plan', {
      goal: 'Plan it',
      objective: 'A plan',
    });
    expectError(refused, 409, 'trust_required');
    expect(refused.body).toMatchObject({
      fix: 'Run `konductor flow trust library/k-plan` in a terminal in the project folder, then press Run again.',
    });
  });

  it('checks the params against the entry', async () => {
    const refused = await startLibrary(stub(), 'library/k-plan', {
      goal: 'Plan it',
    });
    expectError(refused, 422, 'bad_params');
  });
});

describe('POST /api/run of a Library entry while a run is active', () => {
  const stub = useStub({
    root: ENTRY,
    files: ENTRY_FILES,
    behavior: { busy: true },
  });

  it('is already_running and starts nothing', async () => {
    const reply = await startLibrary(stub(), READY);
    expectError(reply, 409, 'already_running');
    const { run_id: active } = reply.body as { run_id: string };
    const { runs } = (await stub().client.get('/api/runs')).body as {
      runs: { run_id: string }[];
    };
    expect(runs.filter((run) => run.run_id !== active)).toEqual([]);
  });
});

describe('POST /api/run of a Library entry with no harness', () => {
  const stub = useStub({
    root: ENTRY,
    files: ENTRY_FILES,
    behavior: { harnessUnavailable: true },
  });

  it('is harness_unavailable and starts nothing', async () => {
    expectError(await startLibrary(stub(), READY), 409, 'harness_unavailable');
    expect((await stub().client.get('/api/runs')).body).toEqual({ runs: [] });
  });
});

describe('the session of a server that runs Library entries', () => {
  const stub = useStub({}, false);

  it('lists startLibraryRun among its capabilities', async () => {
    const reply = await stub().client.post('/api/session', {
      code: LAUNCH_CODE,
    });
    expect(reply.body).toMatchObject({
      capabilities: expect.arrayContaining(['startLibraryRun']),
    });
  });
});

describe('POST /api/run of a Library entry with no workflow open', () => {
  const stub = useStub({ root: null });

  it('checks the name format first, then says nothing is open', async () => {
    expectError(await startLibrary(stub(), READY), 409, 'no_workflow_open');
    expectError(
      await startLibrary(stub(), 'library/k-absent'),
      409,
      'no_workflow_open',
    );
    expectError(await startLibrary(stub(), 'library/K-plan'), 400, 'bad_name');
  });
});
