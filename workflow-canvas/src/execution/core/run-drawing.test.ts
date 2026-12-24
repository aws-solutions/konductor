// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { WorkflowView } from '../../api/types';
import {
  applyRunEvents,
  startFollowing,
  type FollowedRun,
  type RunEvent,
} from './run-follow';
import {
  CARD_CONSOLE_LINES,
  runDrawingSpec,
  stageRunCard,
  UNREPORTED_RUN_CARD,
} from './run-drawing';

const VIEW: WorkflowView = {
  name: 'hello',
  intent: {
    outcome: 'Add a greeting to the README',
    accept: [{ id: 'readme-exists', file: 'README.md' }],
  },
  params: { goal: { default: 'Add a greeting' } },
  stages: [
    {
      name: 'draft',
      kind: 'agent',
      agent: 'k-developer',
      prompt: 'Write the greeting.\nKeep it short.',
      outputs: { plan: 'PLAN.md' },
      range: { line: 1, end_line: 2 },
    },
    {
      name: 'review',
      kind: 'agent',
      agent: 'k-quality-assurance',
      prompt_file: 'review.md',
      range: { line: 3, end_line: 4 },
    },
  ],
};

const line = (seq: number, stage: string, n: number): RunEvent => ({
  seq,
  type: 'console',
  stage,
  n,
  text: `line ${n}`,
});

function runWith(events: readonly RunEvent[]): FollowedRun {
  return applyRunEvents(startFollowing(['draft', 'review']), [...events]);
}

const stageOf = (run: FollowedRun, name: string) =>
  run.stages.find((stage) => stage.name === name)!;

describe('stageRunCard', () => {
  it.each([
    ['pending', 'Queued', 0],
    ['running', 'Running', undefined],
    ['passed', 'Passed', 1],
    ['blocked', 'Blocked', 1],
  ] as const)(
    'gives a %s stage the word %s and the bar %s',
    (status, word, done) => {
      const run = runWith(
        status === 'pending'
          ? []
          : [
              {
                seq: 1,
                type: 'stage_state',
                stage: 'draft',
                status,
                ...(status === 'blocked' ? { reason: 'TIMEOUT' } : {}),
              },
            ],
      );

      const card = stageRunCard(stageOf(run, 'draft'), false);

      expect(card.state).toBe(status);
      expect(card.word).toBe(word);
      expect(card.done).toBe(done);
    },
  );

  it.each([
    ['pending', 'Not run'],
    ['running', 'Not finished'],
  ] as const)('says a %s stage of a finished run is %s', (status, word) => {
    const run = runWith(
      status === 'pending'
        ? []
        : [{ seq: 1, type: 'stage_state', stage: 'draft', status }],
    );

    expect(stageRunCard(stageOf(run, 'draft'), true).word).toBe(word);
  });

  it('keeps only the last lines of the stage, and says earlier ones are left out', () => {
    const run = runWith(
      Array.from({ length: CARD_CONSOLE_LINES + 2 }, (_, index) =>
        line(index + 1, 'draft', index + 1),
      ),
    );

    const card = stageRunCard(stageOf(run, 'draft'), false);

    expect(card.lines).toHaveLength(CARD_CONSOLE_LINES);
    expect(card.lines.at(-1)).toBe(`line ${CARD_CONSOLE_LINES + 2}`);
    expect(card.dropped).toBe(true);
  });

  it('leaves out the result line of a stage that passed, with no gap said', () => {
    const run = runWith([
      line(1, 'draft', 1),
      {
        seq: 2,
        type: 'console',
        stage: 'draft',
        n: 2,
        text: 'KONDUCTOR_RESULT {"status": "success"}',
      },
      { seq: 3, type: 'stage_state', stage: 'draft', status: 'passed' },
    ]);

    const card = stageRunCard(stageOf(run, 'draft'), true);

    expect(card.lines).toEqual(['line 1']);
    expect(card.dropped).toBeUndefined();
  });

  it('says nothing is left out while every line of the stage is shown', () => {
    const run = runWith([line(1, 'draft', 1)]);

    const card = stageRunCard(stageOf(run, 'draft'), false);

    expect(card.lines).toEqual(['line 1']);
    expect(card.dropped).toBeUndefined();
    expect(card.emptyNote).toBeUndefined();
  });

  it('says a stage with no line yet may still print one', () => {
    const run = runWith([
      { seq: 1, type: 'stage_state', stage: 'draft', status: 'running' },
    ]);

    expect(stageRunCard(stageOf(run, 'draft'), false).emptyNote).toBe(
      'No output yet',
    );
  });

  it.each([
    ['the run has ended', true, 'passed'],
    ['the stage has finished', false, 'passed'],
  ] as const)('says no line is held once %s', (_what, runFinished, status) => {
    const run = runWith([
      { seq: 1, type: 'stage_state', stage: 'draft', status },
    ]);

    expect(stageRunCard(stageOf(run, 'draft'), runFinished).emptyNote).toBe(
      'No output held',
    );
  });
});

describe('stageRunCard on a server that reports no output', () => {
  it.each([false, true])(
    'says no output is reported rather than that a line may come (run finished: %s)',
    (runFinished) => {
      const run = runWith([
        { seq: 1, type: 'stage_state', stage: 'draft', status: 'running' },
      ]);

      expect(
        stageRunCard(stageOf(run, 'draft'), runFinished, true).emptyNote,
      ).toBe('No output reported');
    },
  );

  it('carries the flag to every card of the drawing', () => {
    const run = runWith([
      { seq: 1, type: 'stage_state', stage: 'draft', status: 'running' },
    ]);
    const spec = runDrawingSpec(VIEW, run, { outputUnreported: true });

    expect(spec.stages.map((stage) => stage.run?.emptyNote)).toEqual([
      'No output reported',
      'No output reported',
    ]);
  });
});

describe('runDrawingSpec', () => {
  it('takes the keys of the file, so Run and Design draw the same cards', () => {
    const spec = runDrawingSpec(VIEW, undefined);

    expect(spec).toEqual({
      name: 'hello',
      intent: { outcome: 'Add a greeting to the README' },
      paramCount: 1,
      checkCount: 1,
      readOnly: true,
      runMode: true,
      stages: [
        {
          name: 'draft',
          agent: 'k-developer',
          prompt: 'Write the greeting.\nKeep it short.',
          outputs: { plan: 'PLAN.md' },
        },
        {
          name: 'review',
          agent: 'k-quality-assurance',
          prompt_file: 'review.md',
        },
      ],
    });
  });

  it.each([
    ['human_review', 'human_review'],
    ['human_input', 'human_input'],
    ['agent', undefined],
    ['newer', undefined],
  ])('draws a stage of kind %s with the kind %j', (kind, drawn) => {
    const spec = runDrawingSpec(
      { ...VIEW, stages: [{ ...VIEW.stages[0]!, kind }] },
      undefined,
    );
    expect(spec.stages[0]!.kind).toBe(drawn);
  });

  it('puts the state of each stage of the run on its card', () => {
    const run = runWith([
      { seq: 1, type: 'stage_state', stage: 'draft', status: 'passed' },
      { seq: 2, type: 'stage_state', stage: 'review', status: 'running' },
      line(3, 'review', 1),
    ]);

    const spec = runDrawingSpec(VIEW, run);

    expect(spec.stages.map((stage) => stage.run)).toEqual([
      {
        state: 'passed',
        word: 'Passed',
        done: 1,
        lines: [],
        emptyNote: 'No output held',
      },
      { state: 'running', word: 'Running', lines: ['line 1'] },
    ]);
  });

  it('leaves a stage the run does not have without a run state', () => {
    const run = applyRunEvents(startFollowing(['draft']), [
      { seq: 1, type: 'stage_state', stage: 'draft', status: 'passed' },
    ]);

    const spec = runDrawingSpec(VIEW, run);

    expect(spec.stages[0]?.run?.state).toBe('passed');
    expect(spec.stages[1]?.run).toBeUndefined();
  });

  it('gives only the stages the run named a state, drawn against another file', () => {
    const run = applyRunEvents(startFollowing(['draft', 'review']), [
      { seq: 1, type: 'stage_state', stage: 'draft', status: 'passed' },
    ]);

    const spec = runDrawingSpec(VIEW, run, {
      runFinished: true,
      ofThisRun: false,
    });

    expect(spec.stages[0]?.run?.word).toBe('Passed');
    // Not left out: an omitted card is the card of a page with no run, which
    // says no run has started, and this run has been and gone.
    expect(spec.stages[1]?.run).toEqual(UNREPORTED_RUN_CARD);
    expect(spec.stages[1]?.run?.done).toBeUndefined();
    expect(UNREPORTED_RUN_CARD.word).not.toContain('Not run');
  });

  it('counts no params and no checks for a file that declares none', () => {
    const spec = runDrawingSpec(
      { ...VIEW, params: undefined, intent: { outcome: 'Ship it' } },
      undefined,
    );

    expect(spec.paramCount).toBe(0);
    expect(spec.checkCount).toBe(0);
  });
});
