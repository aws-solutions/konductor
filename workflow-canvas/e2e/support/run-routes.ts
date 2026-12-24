// SPDX-License-Identifier: Apache-2.0
import { expect, type Page } from '@playwright/test';

const RUN_ID = '20261024-0412-a7b3c';

/** Makes the page's call to start a run fail with the status and body. */
export async function refuseRunsWith(
  page: Page,
  status: number,
  body: { error: string; code: string; fix?: string },
): Promise<void> {
  await page.route('**/api/run', (route) =>
    route.fulfill({ status, json: body }),
  );
}

/** One event of a run, as `GET /api/runs/{id}/events` sends it. */
export type RunEventBody = Record<string, unknown> & { seq: number };

/** The `stage_state` event of a stage that passed, at `at` when given. */
export const passed = (
  seq: number,
  stage: string,
  at?: string,
): RunEventBody => ({
  seq,
  type: 'stage_state',
  stage,
  status: 'passed',
  ...(at === undefined ? {} : { at }),
});

/** The `stage_state` event of a stage that passed and reported those paths. */
export const passedWithOutputs = (
  seq: number,
  stage: string,
  outputs: readonly string[],
): RunEventBody => ({ ...passed(seq, stage), outputs });

/** The `stage_state` event of a stage that is at work, at `at` when given. */
export const running = (
  seq: number,
  stage: string,
  at?: string,
): RunEventBody => ({
  seq,
  type: 'stage_state',
  stage,
  status: 'running',
  ...(at === undefined ? {} : { at }),
});

/** The `stage_state` event of a gate that asks a person, until `endsAt`. */
export const waiting = (
  seq: number,
  stage: string,
  endsAt = '2026-10-24T05:12:05Z',
  at?: string,
): RunEventBody => ({
  seq,
  type: 'stage_state',
  stage,
  status: 'waiting',
  wait_ends_at: endsAt,
  ...(at === undefined ? {} : { at }),
});

/** One `console` event: line `n` of the standard output of a stage. */
export const consoleLine = (
  seq: number,
  stage: string,
  n: number,
  text: string,
): RunEventBody => ({ seq, type: 'console', stage, n, text });

/** The `stage_state` event of a stage that stopped the run. */
export const blocked = (
  seq: number,
  stage: string,
  reason: string,
  detail?: string,
): RunEventBody => ({
  seq,
  type: 'stage_state',
  stage,
  status: 'blocked',
  reason,
  ...(detail === undefined ? {} : { detail }),
});

/** When the runs of these routes end, 44 seconds after they start. */
const FINISHED_AT = '2026-10-24T04:12:49Z';

/** The `run_finished` event of a run that ended with the status. */
export const runFinished = (
  seq: number,
  status: 'passed' | 'halted',
): RunEventBody => ({
  seq,
  type: 'run_finished',
  at: FINISHED_AT,
  status,
  exit_code: status === 'passed' ? 0 : 1,
});

/** The `run_finished` event of a run that passed. */
export const runPassed = (seq: number): RunEventBody =>
  runFinished(seq, 'passed');

type RunRowStatus = 'running' | 'waiting' | 'passed' | 'halted';

/**
 * One row of `GET /api/runs` from a server older than `finished_at` and
 * `harness` on `RunSummary`.
 */
export function olderRunRow(status: RunRowStatus = 'passed') {
  return {
    run_id: RUN_ID,
    started_at: '2026-10-24T04:12:05Z',
    status,
    goal: 'Add a greeting to the README',
    goal_truncated: false,
  };
}

/** One row of `GET /api/runs`, with the end and the harness of the run. */
export function runRow(status: RunRowStatus = 'passed') {
  return {
    ...olderRunRow(status),
    finished_at:
      status === 'running' || status === 'waiting' ? null : FINISHED_AT,
    harness: 'kiro-cli',
  };
}

/** One `stages` entry of `GET /api/runs/{id}`. */
export type RunStageBody = {
  status: string;
  reason?: string;
  detail?: string;
  input_open?: true;
  input_ends_at?: string;
  kind?: string;
  wait_ends_at?: string;
  answer_open?: boolean;
  instruction?: string;
  outcome?: string;
  questions?: readonly { name: string; path: string }[];
  note_path?: string;
};

/** The body of `GET /api/runs/{id}` for a run at those stage states. */
export function runBody(
  stages: Record<string, RunStageBody>,
  status: 'running' | 'waiting' | 'passed' | 'halted' = 'running',
) {
  const going = status === 'running' || status === 'waiting';
  return {
    run: {
      run_id: RUN_ID,
      workflow: 'hello',
      harness: 'kiro-cli',
      status,
      started_at: '2026-10-24T04:12:05Z',
      finished_at: going ? null : FINISHED_AT,
      exit_code: going ? null : status === 'passed' ? 0 : 1,
      order: Object.keys(stages),
      stages,
      checks: {},
    },
  };
}

/** A sequence of run-read bodies that the spec steps, one state at a time. */
export interface RunStateScript {
  /**
   * Waits for the route to have answered with the body it is on, then moves
   * to the one after it. The last body stands for every read after it.
   */
  next(): Promise<void>;
  /** The body indexes the route has answered with, in the order it sent them. */
  served(): readonly number[];
}

/**
 * Answers the calls of a run that is followed by reading it, for a server
 * that does not serve the event stream: the start is accepted, the past runs
 * are the rows given, and the run reads answer with the body the returned
 * script is on until the spec steps it on. The event stream answers the 404
 * the real server does, so a page that called it anyway would be seen to.
 */
export async function answerRunStates(
  page: Page,
  bodies: readonly ReturnType<typeof runBody>[],
  runs: readonly ReturnType<typeof olderRunRow>[] = [runRow('running')],
): Promise<RunStateScript> {
  // The spec steps the sequence, after it has seen the state on screen. The
  // poller, the checks reader and the harness reader all call this same path
  // and cannot be told apart by URL or method, so neither a count of reads
  // nor a clock can say which body a poll receives: a cursor would hand a
  // poll whatever the other readers had left, and a wall-clock window would
  // drop a state whose poll arrived late. Stepping from the screen leaves
  // nothing for a reader or a scheduler to skip.
  let at = 0;
  const served: number[] = [];
  await page.route('**/api/run', (route) =>
    route.fulfill({ status: 202, json: { run_id: RUN_ID } }),
  );
  await page.route('**/api/runs', (route) => route.fulfill({ json: { runs } }));
  await page.route('**/api/runs/*', (route) => {
    served.push(at);
    // The real server sends no such field. It rides along so a trace of a
    // failed run shows which body every read was given.
    return route.fulfill({ json: { ...bodies[at], run_state_index: at } });
  });
  // Registered last, so it wins over the read above for this path.
  await page.route('**/api/runs/*/events*', (route) =>
    route.fulfill({
      status: 404,
      json: { code: 'not_found', error: 'There is no such path.' },
    }),
  );
  return {
    served: () => [...served],
    next: async () => {
      const current = at;
      await expect
        .poll(() => served.includes(current), {
          message:
            `run state ${current} of ${bodies.length} was never read, so ` +
            `the states after it would have been skipped. The route ` +
            `answered with ${served.join(', ') || 'no body'}`,
        })
        .toBe(true);
      at = Math.min(current + 1, bodies.length - 1);
    },
  };
}

/**
 * Answers the calls of a run with fixed replies: the start is accepted, the
 * events come in one page, the past runs are the rows given and the run's
 * check states are the map given. The stub
 * runs one run at a time, so this leaves it for the tests that run on it,
 * and a run here never waits the three seconds a stage takes there.
 */
export async function answerRunWith(
  page: Page,
  events: readonly RunEventBody[],
  runs: readonly (ReturnType<typeof olderRunRow> & {
    readonly finished_at?: string | null;
    readonly harness?: string;
  })[] = [runRow()],
  {
    finished = true,
    checks = {},
    params,
  }: {
    readonly finished?: boolean;
    readonly checks?: Readonly<Record<string, string>>;
    /** The run's `params`, which an older server leaves out. */
    readonly params?: Readonly<Record<string, string>>;
  } = {},
): Promise<void> {
  await page.route('**/api/run', (route) =>
    route.fulfill({ status: 202, json: { run_id: RUN_ID } }),
  );
  await page.route('**/api/runs', (route) => route.fulfill({ json: { runs } }));
  await page.route('**/api/runs/*', (route) =>
    route.fulfill({
      json: { run: { checks, ...(params === undefined ? {} : { params }) } },
    }),
  );
  await answerNoKeptOutput(page);
  // Registered last, so it wins over the list route above for this path.
  await page.route('**/api/runs/*/events*', (route) =>
    route.fulfill({
      json: { events, next: events.at(-1)?.seq ?? 0, finished },
    }),
  );
}

/** One record of a stage's kept output file. */
export type KeptRecordBody = { kind: string; text: string };

/**
 * Answers the read of every stage's kept output with these records, whole and
 * finished. Registered after `answerRunWith`, it wins over its answer.
 */
export async function answerKeptOutputWith(
  page: Page,
  records: readonly KeptRecordBody[],
): Promise<void> {
  const size = records.reduce(
    (total, record) => total + JSON.stringify(record).length + 1,
    0,
  );
  await page.route('**/api/runs/*/stages/*/output*', (route) =>
    route.fulfill({
      json: { size, next_offset: size, records, finished: true },
    }),
  );
}

/**
 * Answers the read of every stage's kept output with 404 `no_output`, as for
 * a run the routes made up, whose stages kept no file on the server.
 */
export async function answerNoKeptOutput(page: Page): Promise<void> {
  await page.route('**/api/runs/*/stages/*/output*', (route) =>
    route.fulfill({
      status: 404,
      json: { error: 'This stage kept no output.', code: 'no_output' },
    }),
  );
}

/** What a gate that waits asks, as `GET /api/runs/{id}` gives it on the stage. */
export type GateBody = Pick<
  RunStageBody,
  'kind' | 'answer_open' | 'instruction' | 'outcome' | 'questions' | 'note_path'
>;

/** A recorded answer of a gate: the stage it was sent to and its body. */
export interface GateAnswerCall {
  readonly stage: string;
  readonly body: unknown;
}

/**
 * Answers the calls of a run whose stage `gateStage` waits for a person. The events are held in a list, so the run
 * goes on once the answer is taken: the gate passes, and then `next` runs, or the run ends when there is none.
 * `refuse` answers the first answers with that status and body. The returned `calls` holds every answer the page
 * sent.
 */
export async function answerGateRun(
  page: Page,
  gate: GateBody,
  {
    gateStage = 'review',
    next,
    ends = new Date(Date.now() + (59 * 60 + 12) * 1000)
      .toISOString()
      .slice(0, 19)
      .concat('Z'),
    refuse = [],
    expireAfterMs,
    order = ['draft', 'review'],
  }: {
    /** The stages of the recipe in order; those before `gateStage` have passed. */
    readonly order?: readonly string[];
    /** The gate times out this long after the run was set up: it is blocked with `TIMEOUT`, and the run halts. */
    readonly expireAfterMs?: number;
    readonly gateStage?: string;
    readonly next?: string;
    readonly ends?: string;
    readonly refuse?: readonly {
      readonly status: number;
      readonly body: { error: string; code: string };
    }[];
  } = {},
): Promise<GateAnswerCall[]> {
  const earlier = order.slice(0, Math.max(order.indexOf(gateStage), 0));
  const before = earlier.flatMap((name, at) => [
    running(2 * at + 1, name),
    passed(2 * at + 2, name),
  ]);
  const events: RunEventBody[] = [
    ...before,
    waiting(before.length + 1, gateStage, ends),
  ];
  let answered = false;
  let expired = false;
  // The time runs from the first read of the events, so a slow load of the page does not spend it.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expireSoon = () => {
    if (expireAfterMs === undefined || timer !== undefined) return;
    timer = setTimeout(() => {
      const seq = events.length + 1;
      events.push(
        blocked(seq, gateStage, 'TIMEOUT'),
        runFinished(seq + 1, 'halted'),
      );
      expired = true;
    }, expireAfterMs);
  };
  await answerRunWith(page, events, [runRow('waiting')], { finished: false });
  await page.route('**/api/runs/*', (route) => {
    const gateBody: RunStageBody = expired
      ? { status: 'blocked', reason: 'TIMEOUT', wait_ends_at: ends }
      : answered
        ? { status: 'passed' }
        : { status: 'waiting', wait_ends_at: ends, ...gate };
    // The stages before the gate have passed; after the answer the stage `next` runs, or the run has ended.
    const stages: Record<string, RunStageBody> = Object.fromEntries(
      order.map((name): [string, RunStageBody] => [
        name,
        name === gateStage
          ? gateBody
          : earlier.includes(name)
            ? { status: 'passed' }
            : { status: answered && name === next ? 'running' : 'pending' },
      ]),
    );
    return route.fulfill({
      json: runBody(
        stages,
        expired
          ? 'halted'
          : !answered
            ? 'waiting'
            : next === undefined
              ? 'passed'
              : 'running',
      ),
    });
  });
  await page.route('**/api/runs/*/events*', (route) => {
    expireSoon();
    const after = Number(
      new URL(route.request().url()).searchParams.get('after') ?? 0,
    );
    return route.fulfill({
      json: {
        events: events.filter((event) => event.seq > after),
        next: events.at(-1)?.seq ?? 0,
        finished: expired || (answered && next === undefined),
      },
    });
  });
  const calls: GateAnswerCall[] = [];
  const refusals = [...refuse];
  await page.route('**/api/runs/*/stages/*/answer', (route) => {
    calls.push({
      stage: route.request().url().split('/').at(-2) ?? '',
      body: route.request().postDataJSON(),
    });
    const refused = refusals.shift();
    if (refused) {
      return route.fulfill({ status: refused.status, json: refused.body });
    }
    const seq = events.length + 1;
    events.push(
      passed(seq, gateStage),
      next === undefined ? runPassed(seq + 1) : running(seq + 1, next),
    );
    answered = true;
    return route.fulfill({
      json: runBody(
        { draft: { status: 'passed' }, review: { status: 'passed' } },
        'passed',
      ),
    });
  });
  return calls;
}
