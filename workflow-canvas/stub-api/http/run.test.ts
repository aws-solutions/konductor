// SPDX-License-Identifier: Apache-2.0
/** Calls POST /api/run and GET /api/runs/{id} over HTTP; time is a fake clock. */
import { describe, expect, it } from 'vitest';
import { MAX_PARAM_CHARS } from '../core/contract.ts';
import { STAGE_REASONS } from '../core/model.ts';
import { sha256Hex } from '../core/hash.ts';
import { DEFAULT_STAGE_MS } from '../core/runs.ts';
import { SAMPLE_FILES } from '../core/sample.ts';
import {
  expectContract,
  expectError,
  responseExample,
} from '../test-support/contract.ts';
import {
  openStub,
  signIn,
  useStub,
  type TestStub,
  AGENT_KIND,
} from '../test-support/harness.ts';
import { oneStageWorkflow } from '../test-support/workflows.ts';
import type { Behavior } from '../core/sample.ts';

const RUN = '/api/run';
const RUNS = '/api/runs/{id}';
const GOAL = { params: { goal: 'Add a greeting to the README' } };

async function start(stub: TestStub): Promise<string> {
  const reply = await stub.client.post(RUN, GOAL);
  expectContract(reply, 'POST', RUN);
  return (reply.body as { run_id: string }).run_id;
}

async function stagesOf(stub: TestStub, runId: string): Promise<string[]> {
  const reply = await stub.client.get(`/api/runs/${runId}`);
  expectContract(reply, 'GET', RUNS);
  const { run } = reply.body as {
    run: { stages: Record<string, { status: string }> };
  };
  return Object.values(run.stages).map((stage) => stage.status);
}

describe('POST /api/run', () => {
  const stub = useStub();

  it('accepts the run without a name and returns its id', async () => {
    const reply = await stub().client.post(RUN, GOAL);
    expectContract(reply, 'POST', RUN);
    expect(reply.status).toBe(202);
    expect(reply.body).toEqual({ run_id: '20261024-0412-00001' });
  });

  it('accepts the root by name', async () => {
    const reply = await stub().client.post(RUN, { name: 'hello', ...GOAL });
    expectContract(reply, 'POST', RUN);
    expect(reply.status).toBe(202);
  });

  it('refuses another name and starts nothing', async () => {
    const refused = await stub().client.post(RUN, { name: 'other', ...GOAL });
    expectContract(refused, 'POST', RUN);
    expectError(refused, 403, 'read_only_workflow');
    expect((refused.body as { error: string }).error).toMatch(
      /Reload the page/,
    );

    const accepted = await stub().client.post(RUN, GOAL);
    expect(accepted.status).toBe(202);
  });

  it('refuses a second run while one is active, with the id of the first', async () => {
    const runId = await start(stub());
    const reply = await stub().client.post(RUN, GOAL);
    expectContract(reply, 'POST', RUN);
    expect(reply.status).toBe(409);
    expect(reply.body).toEqual({
      ...(responseExample('POST', RUN, 409, 'busy') as object),
      run_id: runId,
    });
  });

  it('accepts a new run once the first has finished', async () => {
    const first = await start(stub());
    stub().clock.advance(2 * DEFAULT_STAGE_MS);
    const second = await start(stub());
    expect(second).not.toBe(first);
  });

  it('works from the saved file: a save after the start does not change the run', async () => {
    const { client } = stub();
    const runId = await start(stub());
    const loaded = (await client.get('/api/workflow')).body as { hash: string };
    const text = oneStageWorkflow('only', 'k-developer');
    expect(
      (await client.put('/api/workflow', { text, base_hash: loaded.hash }))
        .status,
    ).toBe(200);
    expect(await stagesOf(stub(), runId)).toHaveLength(2);
  });

  it.each([
    ['no goal', { params: {} }],
    ['an empty goal', { params: { goal: '' } }],
    [
      'a param the workflow does not declare',
      { params: { goal: 'x', topic: 'y' } },
    ],
    ['a name that is not a param name', { params: { goal: 'x', Topic: 'y' } }],
    ['a goal of 2049 characters', { params: { goal: 'x'.repeat(2049) } }],
    ['a goal with a NUL character', { params: { goal: 'a\u0000b' } }],
    ['a goal of white space only', { params: { goal: '  \n ' } }],
  ])('is bad_params with %s', async (_, body) => {
    const reply = await stub().client.post(RUN, body);
    expectContract(reply, 'POST', RUN);
    expect(reply.status).toBe(422);
    expect(reply.body).toMatchObject({ code: 'bad_params' });
  });

  it('says so when a param holds a NUL character', async () => {
    const body = { params: { goal: 'x', topic: 'a\u0000b' } };
    const reply = await stub().client.post(RUN, body);
    expectError(reply, 422, 'bad_params');
    expect((reply.body as { error: string }).error).toContain('NUL');
  });

  it('judges a blank goal by the white space of the engine', async () => {
    // Rust trims U+0085 and not U+FEFF, and JavaScript the other way round.
    const next = await stub().client.post(RUN, { params: { goal: '\u0085' } });
    expectError(next, 422, 'bad_params');
    const bom = await stub().client.post(RUN, { params: { goal: '\uFEFF' } });
    expect(bom.status).toBe(202);
  });

  it('checks the params in name order, as the engine does', async () => {
    const params = {
      goal: 'x',
      b: 'a\u0000b',
      a: 'x'.repeat(MAX_PARAM_CHARS + 1),
    };
    const reply = await stub().client.post(RUN, { params });
    expectError(reply, 422, 'bad_params');
    const { error } = reply.body as { error: string };
    expect(error).toContain('`a`');
    expect(error).not.toContain('NUL');
  });

  it('does not echo a param name that starts like a credential', async () => {
    const body = { params: { goal: 'x', ghp_abcdef: 'v' } };
    const reply = await stub().client.post(RUN, body);
    expectError(reply, 422, 'bad_params');
    const { error } = reply.body as { error: string };
    expect(error).not.toContain('ghp_');
    expect(error).toContain('(not shown)');
  });

  it('accepts a goal of 2048 code points', async () => {
    const goal = '😀'.repeat(2048);
    expect((await stub().client.post(RUN, { params: { goal } })).status).toBe(
      202,
    );
  });

  it.each([
    ['no params', {}],
    ['params that is not an object', { params: 'x' }],
    ['a goal that is not a string', { params: { goal: 7 } }],
    ['a param that is not a string', { params: { goal: 'x', topic: 7 } }],
    ['another field', { params: { goal: 'x' }, extra: 1 }],
    // The shape of every value comes before any limit or rule about a value.
    [
      'a goal over the limit and a param that is not a string',
      { params: { goal: 'x'.repeat(3000), topic: 5 } },
    ],
    ['no goal and a param that is not a string', { params: { topic: 5 } }],
    [
      'a bad name and, after it, a value that is not a string',
      { params: { goal: 'x', Topic: 'y', topic: 5 } },
    ],
  ])('is a bad request with %s', async (_, body) => {
    expectError(await stub().client.post(RUN, body), 400, 'bad_request');
  });

  it('is bad_params with a param longer than the goal may be', async () => {
    const body = { params: { goal: 'x', topic: 'y'.repeat(2049) } };
    expectError(await stub().client.post(RUN, body), 422, 'bad_params');
  });

  it('checks the goal before the state of the run', async () => {
    await start(stub());
    expectError(
      await stub().client.post(RUN, { params: {} }),
      422,
      'bad_params',
    );
  });
});

describe('POST /api/run when the root has no file', () => {
  const stub = useStub({ files: {} });

  it('is not_found', async () => {
    expectError(await stub().client.post(RUN, GOAL), 404, 'not_found');
  });
});

describe('POST /api/run when the saved file has errors', () => {
  const stub = useStub({ files: { hello: 'name: hello\nowner: me\n' } });

  it('is invalid_workflow, with the diagnostics', async () => {
    const reply = await stub().client.post(RUN, GOAL);
    expectContract(reply, 'POST', RUN);
    expect(reply.status).toBe(422);
    expect(reply.body).toMatchObject({
      code: 'invalid_workflow',
      diagnostics: [
        { code: 'MISSING_KEY' },
        { code: 'MISSING_KEY' },
        { code: 'MISSING_KEY' },
        { code: 'MISSING_KEY' },
        { code: 'UNKNOWN_KEY' },
      ],
    });
  });
});

describe('GET /api/runs/{id}', () => {
  const stub = useStub();

  it('shows the first stage running when the run starts', async () => {
    const runId = await start(stub());
    const reply = await stub().client.get(`/api/runs/${runId}`);
    expectContract(reply, 'GET', RUNS);
    expect(reply.body).toEqual({
      run: {
        run_id: runId,
        workflow: 'hello',
        harness: 'kiro-cli',
        goal: 'Add a greeting to the README',
        status: 'running',
        started_at: '2026-10-24T04:12:05Z',
        finished_at: null,
        exit_code: null,
        order: ['draft', 'review'],
        stages: {
          draft: { ...AGENT_KIND, status: 'running', outputs: [] },
          review: { ...AGENT_KIND, status: 'pending', outputs: [] },
        },
        checks: { 'readme-exists': 'deferred' },
        params: { goal: 'Add a greeting to the README' },
      },
    });
  });

  it('goes through stage 1, stage 2 and the end as the clock moves', async () => {
    const runId = await start(stub());
    const seen = [await stagesOf(stub(), runId)];
    stub().clock.advance(DEFAULT_STAGE_MS);
    seen.push(await stagesOf(stub(), runId));
    stub().clock.advance(DEFAULT_STAGE_MS);
    seen.push(await stagesOf(stub(), runId));
    expect(seen).toEqual([
      ['running', 'pending'],
      ['passed', 'running'],
      ['passed', 'passed'],
    ]);
    const finished = await stub().client.get(`/api/runs/${runId}`);
    expect(finished.body).toMatchObject({
      run: {
        status: 'passed',
        finished_at: '2026-10-24T04:12:11Z',
        exit_code: 0,
      },
    });
  });

  it('gives the goal the run started with', async () => {
    const goal = 'é'.repeat(2047) + '😀';
    const reply = await stub().client.post(RUN, { params: { goal } });
    expectContract(reply, 'POST', RUN);
    const { run_id } = reply.body as { run_id: string };
    const read = await stub().client.get(`/api/runs/${run_id}`);
    expectContract(read, 'GET', RUNS);
    expect((read.body as { run: { goal: string } }).run.goal).toBe(goal);
  });

  it('gives the goal as it was sent, with its spaces and line breaks', async () => {
    const goal = '  Add a greeting\nto the README  ';
    const reply = await stub().client.post(RUN, { params: { goal } });
    const { run_id } = reply.body as { run_id: string };
    const read = await stub().client.get(`/api/runs/${run_id}`);
    expect((read.body as { run: { goal: string } }).run.goal).toBe(goal);
  });

  it('stays readable after the run has finished', async () => {
    const runId = await start(stub());
    stub().clock.advance(10 * 60_000);
    const reply = await stub().client.get(`/api/runs/${runId}`);
    expect(reply.body).toMatchObject({ run: { status: 'passed' } });
  });

  it('is not_found for an id that was never given', async () => {
    const reply = await stub().client.get('/api/runs/20261024-0412-zzzzz');
    expectContract(reply, 'GET', RUNS);
    expect(reply.status).toBe(404);
    expect(reply.body).toMatchObject({ code: 'not_found' });
  });

  it.each(['abc', '20261024-0412-ABCDE', '20261024-0412-abcd', '../workflow'])(
    'is not_found, like a missing run, for the malformed id %s',
    async (id) => {
      const missing = await stub().client.get('/api/runs/20261024-0412-zzzzz');
      const malformed = await stub().client.get(
        `/api/runs/${encodeURIComponent(id)}`,
      );
      expect(malformed.status).toBe(404);
      expect(malformed.body).toEqual(missing.body);
    },
  );
});

describe('POST /api/run for a workflow that is not trusted', () => {
  const stub = useStub({ root: 'untrusted' });

  it('is trust_required, with the command to run in a terminal', async () => {
    const reply = await stub().client.post(RUN, GOAL);
    expectContract(reply, 'POST', RUN);
    expect(reply.status).toBe(409);
    expect(reply.body).toEqual({
      ...(responseExample('POST', RUN, 409, 'untrusted') as object),
      fix: 'Run `konductor flow trust untrusted` in a terminal in the project folder, then press Run again.',
    });
  });

  it('starts nothing, and says so every time', async () => {
    await stub().client.post(RUN, GOAL);
    const again = await stub().client.post(RUN, GOAL);
    expect(again.body).toMatchObject({ code: 'trust_required' });
    expect(again.body).not.toHaveProperty('run_id');
    expectError(
      await stub().client.get('/api/runs/20261024-0412-00001'),
      404,
      'not_found',
    );
  });

  it('is not a way to grant trust: the contract has no such call', async () => {
    expectError(await stub().client.post('/api/trust', {}), 404, 'not_found');
    expectError(await stub().client.put('/api/trust', {}), 404, 'not_found');
  });
});

describe('POST /api/run while a person answers in the terminal of flow view', () => {
  const pending = useStub({ root: 'pending' });
  // The root is `hello`, so the command in the text is the one of the contract's example.
  const declined = useStub({
    root: 'hello',
    behavior: { untrusted: true, trustQuestion: 'declined' },
  });
  const unanswered = useStub({
    root: 'hello',
    behavior: { untrusted: true, trustQuestion: 'unanswered' },
  });
  const cancelled = useStub({
    root: 'hello',
    behavior: { untrusted: true, trustQuestion: 'cancelled' },
  });

  const canAskOf = async (stub: TestStub): Promise<unknown> => {
    const reply = await stub.client.get('/api/workflow');
    expect(reply.status).toBe(200);
    return (reply.body as { can_ask_trust: unknown }).can_ask_trust;
  };

  const refusal = async (stub: TestStub, example: string): Promise<void> => {
    const reply = await stub.client.post(RUN, GOAL);
    expectContract(reply, 'POST', RUN);
    expect(reply.status).toBe(409);
    expect(reply.body).toEqual(responseExample('POST', RUN, 409, example));
  };

  const HELLO = SAMPLE_FILES.hello ?? '';
  const OTHER = HELLO.replace('Add a greeting', 'Add a salutation');

  // Saves `to` over `from`, which the root holds now.
  const save = async (
    stub: TestStub,
    from: string,
    to: string,
  ): Promise<void> => {
    const saved = await stub.client.put('/api/workflow', {
      text: to,
      base_hash: sha256Hex(from),
    });
    expect(saved.status).toBe(200);
  };

  it('asks the same bytes again at once after a timeout and holds other bytes back for the pause', async () => {
    const { clock } = unanswered();
    expect(await canAskOf(unanswered())).toBe(true);
    await refusal(unanswered(), 'unanswered');
    // The same bytes: the terminal asks at once, and the hint says so.
    expect(await canAskOf(unanswered())).toBe(true);
    await refusal(unanswered(), 'unanswered');
    // Other bytes wait for the pause, which is counted from the latest timeout.
    await save(unanswered(), HELLO, OTHER);
    expect(await canAskOf(unanswered())).toBe(false);
    await refusal(unanswered(), 'cooldown');
    clock.advance(9_999);
    expect(await canAskOf(unanswered())).toBe(false);
    clock.advance(1);
    expect(await canAskOf(unanswered())).toBe(true);
    await refusal(unanswered(), 'unanswered');
    // The third refusal is the last: nothing more is asked in the session.
    expect(await canAskOf(unanswered())).toBe(false);
    await refusal(unanswered(), 'capped');
  });

  it('gives Ctrl+C, a stop and the end of input no same-bytes exemption, and counts them', async () => {
    const { clock } = cancelled();
    expect(await canAskOf(cancelled())).toBe(true);
    await refusal(cancelled(), 'ended');
    expect(await canAskOf(cancelled())).toBe(false);
    await refusal(cancelled(), 'cooldown');
    clock.advance(10_000);
    await refusal(cancelled(), 'ended');
    clock.advance(10_000);
    await refusal(cancelled(), 'ended');
    expect(await canAskOf(cancelled())).toBe(false);
    await refusal(cancelled(), 'capped');
  });

  it('keeps the bytes that timed out as the latest pair only', async () => {
    const { clock } = unanswered();
    await refusal(unanswered(), 'unanswered');
    await save(unanswered(), HELLO, OTHER);
    clock.advance(10_000);
    await refusal(unanswered(), 'unanswered');
    // Back to the first bytes: they are other bytes again, because the pair is the latest only.
    await save(unanswered(), OTHER, HELLO);
    expect(await canAskOf(unanswered())).toBe(false);
    await refusal(unanswered(), 'cooldown');
    clock.advance(10_000);
    expect(await canAskOf(unanswered())).toBe(true);
    await refusal(unanswered(), 'unanswered');
  });

  it('answers trust_pending with no fix and trust_declined with one, as the contract shows them', async () => {
    const open = await pending().client.post(RUN, GOAL);
    expectContract(open, 'POST', RUN);
    expect(open.status).toBe(409);
    expect(open.body).toEqual(responseExample('POST', RUN, 409, 'pending'));
    const no = await declined().client.post(RUN, GOAL);
    expectContract(no, 'POST', RUN);
    expect(no.status).toBe(409);
    expect(no.body).toEqual(responseExample('POST', RUN, 409, 'declined'));
    expect(open.body).not.toHaveProperty('fix');
    expect(no.body).toHaveProperty(
      'fix',
      'Run `konductor flow trust hello` in a terminal in the project folder, then press Run again.',
    );
  });
});

describe('POST /api/run when another program holds the workspace', () => {
  const stub = useStub({ root: 'busy' });

  it('is already_running, with the id of the run that is active', async () => {
    const reply = await stub().client.post(RUN, GOAL);
    expectContract(reply, 'POST', RUN);
    expect(reply.status).toBe(409);
    expect(reply.body).toEqual({
      ...(responseExample('POST', RUN, 409, 'busy') as object),
      run_id: '20261024-0412-00001',
    });
  });

  it('names the same run each time, and the run can be read', async () => {
    const first = (await stub().client.post(RUN, GOAL)).body as {
      run_id: string;
    };
    stub().clock.advance(60 * 60_000);
    const second = (await stub().client.post(RUN, GOAL)).body as {
      run_id: string;
    };
    expect(second.run_id).toBe(first.run_id);
    const read = await stub().client.get(`/api/runs/${first.run_id}`);
    expectContract(read, 'GET', RUNS);
    expect(read.body).toMatchObject({
      run: { status: 'running', stages: { draft: { status: 'running' } } },
    });
  });
});

describe('a run that ends with a blocked stage', () => {
  const stub = useStub({ root: 'blocked' });

  it('halts at the blocked stage with its reason, and leaves the next pending', async () => {
    const runId = await start(stub());
    const statuses = async () =>
      (await stub().client.get(`/api/runs/${runId}`)).body;
    stub().clock.advance(DEFAULT_STAGE_MS);
    expect(await statuses()).toMatchObject({
      run: { status: 'running', exit_code: null },
    });
    stub().clock.advance(DEFAULT_STAGE_MS);
    const reply = await stub().client.get(`/api/runs/${runId}`);
    expectContract(reply, 'GET', RUNS);
    expect(reply.body).toEqual({
      run: {
        run_id: runId,
        workflow: 'blocked',
        harness: 'kiro-cli',
        goal: 'Add a greeting to the README',
        status: 'halted',
        started_at: '2026-10-24T04:12:05Z',
        finished_at: '2026-10-24T04:12:11Z',
        exit_code: 1,
        order: ['draft', 'review', 'wrap-up'],
        stages: {
          draft: {
            ...AGENT_KIND,
            status: 'passed',
            outputs: [],
            output_bytes: expect.any(Number),
          },
          review: {
            ...AGENT_KIND,
            status: 'blocked',
            reason: 'RESULT_MISSING',
            outputs: [],
            output_bytes: expect.any(Number),
          },
          'wrap-up': { ...AGENT_KIND, status: 'pending', outputs: [] },
        },
        checks: { 'readme-exists': 'deferred' },
        params: { goal: 'Add a greeting to the README' },
      },
    });
  });

  it('lets a new run start once it has halted', async () => {
    await start(stub());
    expect((await stub().client.post(RUN, GOAL)).status).toBe(409);
    stub().clock.advance(2 * DEFAULT_STAGE_MS);
    expect((await stub().client.post(RUN, GOAL)).status).toBe(202);
  });
});

// `LOOP_EXHAUSTED` comes only from a loop that runs out of passes, which no
// one fake reply gives: the loop cases in `loops.test.ts` cover it.
describe.each(STAGE_REASONS.filter((r) => r !== 'LOOP_EXHAUSTED'))(
  'a run blocked for %s',
  (reason) => {
    const stub = useStub({ behavior: { blocks: { stage: 0, reason } } });

    it('shows the reason, and the answer matches the contract', async () => {
      const runId = await start(stub());
      stub().clock.advance(DEFAULT_STAGE_MS);
      const reply = await stub().client.get(`/api/runs/${runId}`);
      expectContract(reply, 'GET', RUNS);
      expect(reply.body).toMatchObject({
        run: { stages: { draft: { status: 'blocked', reason } } },
      });
    });
  },
);

describe('POST /api/run after a save', () => {
  const stub = useStub();
  const WORKFLOW = '/api/workflow';

  async function load(): Promise<{ text: string; hash: string }> {
    const reply = await stub().client.get(WORKFLOW);
    return reply.body as { text: string; hash: string };
  }

  async function save(text: string, baseHash: string): Promise<string> {
    const reply = await stub().client.put(WORKFLOW, {
      text,
      base_hash: baseHash,
    });
    expect(reply.status).toBe(200);
    return (reply.body as { hash: string }).hash;
  }

  it('starts a run of the file as it was when the stub started', async () => {
    const reply = await stub().client.post(RUN, GOAL);
    expect(reply.status).toBe(202);
  });

  it.each([
    [
      'a prompt',
      (text: string) =>
        text.replace(
          'agent: k-developer\n',
          'agent: k-developer\n    prompt: Hi\n',
        ),
    ],
    ['an agent', (text: string) => text.replace('k-developer', 'k-architect')],
    ['a name', (text: string) => text.replace('name: review', 'name: check')],
    ['a comment', (text: string) => `# note\n${text}`],
  ])('is trust_required once a save has changed %s', async (_what, change) => {
    const file = await load();
    await save(change(file.text), file.hash);

    const reply = await stub().client.post(RUN, GOAL);
    expectContract(reply, 'POST', RUN);
    expect(reply.status).toBe(409);
    expect(reply.body).toMatchObject({ code: 'trust_required' });
    expect(reply.body).not.toHaveProperty('run_id');
  });

  it('keeps trust for a save of the same bytes', async () => {
    const file = await load();
    await save(file.text, file.hash);

    expect((await stub().client.post(RUN, GOAL)).status).toBe(202);
  });

  it('trusts the file again when a later save restores the trusted bytes', async () => {
    const file = await load();
    const changed = await save(`# note\n${file.text}`, file.hash);
    await save(file.text, changed);

    expect((await stub().client.post(RUN, GOAL)).status).toBe(202);
  });

  it('never grants trust: a run of a changed file stays refused', async () => {
    const file = await load();
    await save(`# note\n${file.text}`, file.hash);

    await stub().client.post(RUN, GOAL);
    const again = await stub().client.post(RUN, GOAL);
    expect(again.body).toMatchObject({ code: 'trust_required' });
  });
});

describe('the order of the refusals of POST /api/run', () => {
  // A workflow that is untrusted, busy, and has no harness, all at once.
  const everything: Behavior = {
    untrusted: true,
    busy: true,
    harnessUnavailable: true,
  };

  describe('with every refusal in play', () => {
    const stub = useStub({ behavior: everything });

    it('answers trust_required first, and reveals no run', async () => {
      const reply = await stub().client.post(RUN, GOAL);
      expectContract(reply, 'POST', RUN);
      expect(reply.body).toMatchObject({ code: 'trust_required' });
      expect(reply.body).not.toHaveProperty('run_id');
    });
  });

  describe('with a run that is active and no harness', () => {
    const stub = useStub({
      behavior: { busy: true, harnessUnavailable: true },
    });

    it('answers already_running before harness_unavailable', async () => {
      const reply = await stub().client.post(RUN, GOAL);
      expectContract(reply, 'POST', RUN);
      expect(reply.body).toMatchObject({ code: 'already_running' });
    });
  });

  describe('with no harness only', () => {
    const stub = useStub({ behavior: { harnessUnavailable: true } });

    it('answers harness_unavailable, with the fix, and starts nothing', async () => {
      const reply = await stub().client.post(RUN, GOAL);
      expectContract(reply, 'POST', RUN);
      expect(reply.status).toBe(409);
      expect(reply.body).toEqual(
        responseExample('POST', RUN, 409, 'missingHarness'),
      );
      expect((await stub().client.post(RUN, GOAL)).status).toBe(409);
    });
  });

  describe('with a file that has errors', () => {
    const stub = useStub({
      behavior: everything,
      files: { hello: 'name: hello\nowner: me\n' },
    });

    it('answers invalid_workflow before trust_required', async () => {
      expectError(await stub().client.post(RUN, GOAL), 422, 'invalid_workflow');
    });
  });

  describe('with no file', () => {
    const stub = useStub({ behavior: everything, files: {} });

    it('answers not_found before everything else', async () => {
      expectError(await stub().client.post(RUN, GOAL), 404, 'not_found');
    });
  });

  describe('with a bad goal', () => {
    const stub = useStub({ behavior: everything });

    it('answers bad_params before anything about the workflow or the runs', async () => {
      expectError(
        await stub().client.post(RUN, { params: {} }),
        422,
        'bad_params',
      );
    });
  });
});

const WITH_DATA = `format: konductor/1
name: hello
version: 0.1.0
intent:
  outcome: Add a greeting to the README
params:
  topic:
    description: What to greet.
    default: the README
stages:
  - name: draft
    agent: k-developer
    prompt: Write about {run.topic} to {draft.design}.
    outputs:
      design: DESIGN.md
  - name: review
    agent: k-quality-assurance
    prompt: Read {draft.design}.
`;

describe('POST /api/run of a workflow that declares data', () => {
  const stub = useStub({ files: { hello: WITH_DATA } });

  it('takes a value for a declared param', async () => {
    const body = { params: { goal: 'g', topic: 'the CHANGELOG' } };
    const reply = await stub().client.post(RUN, body);
    expectContract(reply, 'POST', RUN);
    expect(reply.status).toBe(202);
  });

  it('takes the goal on its own, leaving the param to its default', async () => {
    expect((await stub().client.post(RUN, GOAL)).status).toBe(202);
  });

  it('gives every param value the run started with on a read of the run, defaults included', async () => {
    const topic = `"quoted"\n${'\u00e9'.repeat(20_000)}\u{1f600}`;
    const given = { params: { goal: 'g', topic } };
    const first = await stub().client.post(RUN, given);
    expect(first.status).toBe(202);
    const { run_id } = first.body as { run_id: string };
    const read = await stub().client.get(`/api/runs/${run_id}`);
    expectContract(read, 'GET', RUNS);
    expect((read.body as { run: { params: unknown } }).run.params).toEqual({
      goal: 'g',
      topic,
    });
    stub().clock.advance(DEFAULT_STAGE_MS * 3);
    const second = await stub().client.post(RUN, GOAL);
    expect(second.status).toBe(202);
    const { run_id: other } = second.body as { run_id: string };
    const defaulted = await stub().client.get(`/api/runs/${other}`);
    expect((defaulted.body as { run: { params: unknown } }).run.params).toEqual(
      { goal: GOAL.params.goal, topic: 'the README' },
    );
  });

  it('keeps the param values out of the list of runs', async () => {
    const body = { params: { goal: 'g', topic: 'PARAM-z7q2x' } };
    expect((await stub().client.post(RUN, body)).status).toBe(202);
    const list = await stub().client.get('/api/runs');
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toContain('PARAM-z7q2x');
    expect(JSON.stringify(list.body)).not.toContain('"params"');
  });

  it('takes a declared param of 65536 code points', async () => {
    const topic = '\u{1f600}'.repeat(65_536);
    const body = { params: { goal: 'g', topic } };
    expect((await stub().client.post(RUN, body)).status).toBe(202);
  });

  it('is bad_params with a declared param of 65537 code points', async () => {
    const body = { params: { goal: 'g', topic: 'y'.repeat(65_537) } };
    const reply = await stub().client.post(RUN, body);
    expectContract(reply, 'POST', RUN);
    expectError(reply, 422, 'bad_params');
    expect((reply.body as { error: string }).error).toContain('65536');
  });

  it('is bad_params with a declared param that holds a NUL character', async () => {
    const body = { params: { goal: 'g', topic: 'a\u0000b' } };
    const reply = await stub().client.post(RUN, body);
    expectContract(reply, 'POST', RUN);
    expectError(reply, 422, 'bad_params');
    expect((reply.body as { error: string }).error).toContain('NUL');
  });

  it('keeps the goal on its own, smaller limit', async () => {
    const body = { params: { goal: 'g'.repeat(2049), topic: 'x' } };
    expectError(await stub().client.post(RUN, body), 422, 'bad_params');
  });

  it('refuses a name that is only an inherited property', async () => {
    const body = { params: { goal: 'g', constructor: 'x' } };
    const reply = await stub().client.post(RUN, body);
    expectContract(reply, 'POST', RUN);
    expectError(reply, 422, 'bad_params');
  });

  it('does not echo an undeclared name that may be a secret', async () => {
    const name = 'abcdefghijkl1mnop';
    const reply = await stub().client.post(RUN, {
      params: { goal: 'g', [name]: 'x' },
    });
    expectError(reply, 422, 'bad_params');
    const { error } = reply.body as { error: string };
    expect(error).not.toContain(name);
    expect(error).toContain('(not shown)');
  });
});

// `topic` is required with no default, so only a value in the call will do.
const NEEDS_TOPIC = WITH_DATA.replace(
  '    description: What to greet.\n    default: the README\n',
  '    description: What to greet.\n    required: true\n',
);

describe('POST /api/run of a workflow with a required param', () => {
  const stub = useStub({ files: { hello: NEEDS_TOPIC } });

  it('is bad_params when the call leaves it out', async () => {
    const reply = await stub().client.post(RUN, GOAL);
    expectContract(reply, 'POST', RUN);
    expectError(reply, 422, 'bad_params');
    expect((reply.body as { error: string }).error).toContain('`topic`');
  });

  it('starts the run when the call gives it a value', async () => {
    const body = { params: { goal: 'g', topic: 'the CHANGELOG' } };
    expect((await stub().client.post(RUN, body)).status).toBe(202);
  });

  it('starts the run when the param is required but has a default', async () => {
    const withDefault = NEEDS_TOPIC.replace(
      '    required: true\n',
      '    required: true\n    default: the README\n',
    );
    const other = await openStub({ files: { hello: withDefault } });
    await signIn(other);
    try {
      expect((await other.client.post(RUN, GOAL)).status).toBe(202);
    } finally {
      await other.stub.close();
    }
  });

  it('refuses the run before it asks about trust or an active run', async () => {
    await stub().client.post(RUN, {
      params: { goal: 'g', topic: 'first' },
    });
    expectError(await stub().client.post(RUN, GOAL), 422, 'bad_params');
  });
});

describe('POST /api/run when a declared output is left unwritten', () => {
  const stub = useStub({
    files: { hello: WITH_DATA },
    behavior: { unwrittenOutput: { stage: 'draft', output: 'design' } },
  });

  it('blocks that stage with OUTPUT_MISSING once the run is over', async () => {
    const runId = await start(stub());
    stub().clock.advance(DEFAULT_STAGE_MS * 3);
    const reply = await stub().client.get(`/api/runs/${runId}`);
    expectContract(reply, 'GET', RUNS);
    const { run } = reply.body as {
      run: { status: string; stages: Record<string, unknown> };
    };
    expect(run.status).toBe('halted');
    const { detail, ...stage } = run.stages['draft'] as { detail?: unknown };
    expect(stage).toEqual({
      ...AGENT_KIND,
      status: 'blocked',
      reason: 'OUTPUT_MISSING',
      outputs: [],
      output_bytes: expect.any(Number),
    });
    // The stub sends no detail yet. The real server names the file.
    expect([undefined, 'DESIGN.md: not there']).toContain(detail);
  });
});

describe('POST /api/run when an unwritten output is not declared', () => {
  const stub = useStub({
    files: { hello: WITH_DATA },
    behavior: { unwrittenOutput: { stage: 'draft', output: 'notes' } },
  });

  it('passes every stage, since the stage never had to write it', async () => {
    const runId = await start(stub());
    stub().clock.advance(DEFAULT_STAGE_MS * 3);
    expect(await stagesOf(stub(), runId)).toEqual(['passed', 'passed']);
  });
});

describe('POST /api/run when the unwritten output is only on the prototype', () => {
  const stub = useStub({
    files: { hello: WITH_DATA },
    behavior: { unwrittenOutput: { stage: 'draft', output: 'constructor' } },
  });

  it('passes every stage: an inherited name is not a declared output', async () => {
    const runId = await start(stub());
    stub().clock.advance(DEFAULT_STAGE_MS * 3);
    expect(await stagesOf(stub(), runId)).toEqual(['passed', 'passed']);
  });
});

describe('the checks of a run over HTTP', () => {
  const CHECKED = `format: konductor/1
name: hello
version: 0.1.0
intent:
  outcome: Add a greeting to the README
  accept:
    - id: tests-pass
      run: [make, test]
    - id: readme-exists
      file: README.md
stages:
  - name: draft
    agent: k-developer
    done_when: [readme-exists]
  - name: review
    agent: k-quality-assurance
`;
  const stub = useStub({ files: { hello: CHECKED } });

  const checksOf = async (runId: string) => {
    const reply = await stub().client.get(`/api/runs/${runId}`);
    expectContract(reply, 'GET', RUNS);
    return (reply.body as { run: { checks: Record<string, string> } }).run
      .checks;
  };

  it('defers every declared check while the first stage runs', async () => {
    const runId = await start(stub());

    expect(await checksOf(runId)).toEqual({
      'readme-exists': 'deferred',
      'tests-pass': 'deferred',
    });
  });

  it('verifies the check of a stage that has passed, and defers the rest', async () => {
    const runId = await start(stub());

    stub().clock.advance(DEFAULT_STAGE_MS);

    expect(await checksOf(runId)).toEqual({
      'readme-exists': 'verified',
      'tests-pass': 'deferred',
    });
  });
});

describe('a run of a workflow that declares no check', () => {
  const stub = useStub({
    files: { hello: oneStageWorkflow('draft', 'k-dev') },
  });

  it('reports an empty map of checks', async () => {
    const runId = await start(stub());
    const reply = await stub().client.get(`/api/runs/${runId}`);

    expectContract(reply, 'GET', RUNS);
    expect((reply.body as { run: { checks: unknown } }).run.checks).toEqual({});
  });
});
