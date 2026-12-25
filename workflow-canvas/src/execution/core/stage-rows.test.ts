// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { attentionFor } from './attention';
import {
  applyRunEvents,
  startFollowing,
  type FollowedRun,
  type RunEvent,
} from './run-follow';
import { stageRows, type RowStage } from './stage-rows';

const STAGES: readonly RowStage[] = [
  { name: 'draft', agent: 'k-developer' },
  { name: 'review', agent: 'k-quality-assurance' },
];

const line = (
  seq: number,
  stage: string,
  n: number,
  text: string,
): RunEvent => ({
  seq,
  type: 'console',
  stage,
  n,
  text,
});

function runWith(events: RunEvent[]): FollowedRun {
  return applyRunEvents(startFollowing(['draft', 'review']), events);
}

const RUNNING = runWith([
  { seq: 1, type: 'stage_state', stage: 'draft', status: 'running' },
  line(2, 'draft', 1, 'Reading the goal'),
  { seq: 3, type: 'stage_state', stage: 'draft', status: 'passed' },
  { seq: 4, type: 'stage_state', stage: 'review', status: 'running' },
  line(5, 'review', 1, 'Reading PLAN.md'),
]);

describe('stageRows before a run', () => {
  it('names each stage of the recipe and says nothing has run', () => {
    const rows = stageRows(STAGES, undefined);

    expect(rows.map((row) => [row.name, row.word, row.latest])).toEqual([
      ['draft', 'No run yet', 'Nothing has run yet'],
      ['review', 'No run yet', 'Nothing has run yet'],
    ]);
  });

  it('carries the agent of each stage, which gives the row its icon', () => {
    expect(stageRows(STAGES, undefined).map((row) => row.agent)).toEqual([
      'k-developer',
      'k-quality-assurance',
    ]);
  });

  it('claims no time for a stage that has not run', () => {
    for (const row of stageRows(STAGES, undefined)) {
      expect(row.elapsed).toBeUndefined();
      expect(row.state).toBe('none');
    }
  });
});

describe('stageRows of a run', () => {
  const rows = stageRows(STAGES, RUNNING, {
    spans: {
      draft: { startedAt: 0, endedAt: 4_000 },
      review: { startedAt: 4_000 },
    },
    nowMs: 11_000,
  });

  it('keeps the run order of the file', () => {
    expect(rows.map((row) => row.name)).toEqual(['draft', 'review']);
  });

  it('says where each stage is, in the words the rest of the view uses', () => {
    expect(rows.map((row) => row.word)).toEqual(['Passed', 'Running']);
    expect(rows.map((row) => row.state)).toEqual(['passed', 'running']);
  });

  it('shows the latest line of a stage at work, and the state of one that ended', () => {
    expect(rows.map((row) => row.latest)).toEqual([
      'Finished.',
      'Reading PLAN.md',
    ]);
  });

  it('times a finished stage to its end and a working one up to now', () => {
    expect(rows.map((row) => row.elapsed)).toEqual(['0:04', '0:07']);
  });

  it('says where a stage is when it has printed no line', () => {
    const queued = stageRows(STAGES, runWith([]));

    expect(queued[0]?.latest).toBe('Waiting its turn.');
  });

  it('says a running stage is at work where no output is reported', () => {
    const working = runWith([
      { seq: 1, type: 'stage_state', stage: 'draft', status: 'running' },
    ]);

    expect(
      stageRows(STAGES, working, { outputUnreported: true })[0]?.latest,
    ).toBe('At work.');
  });

  it('reports nothing of a stage the run never named in another file', () => {
    const elsewhere = applyRunEvents(startFollowing(['draft', 'review']), [
      { seq: 1, type: 'stage_state', stage: 'draft', status: 'passed' },
    ]);
    const rows = stageRows(STAGES, elsewhere, { ofThisRun: false });

    expect(rows.map((row) => [row.word, row.state])).toEqual([
      ['Passed', 'passed'],
      ['Not reported', 'unknown'],
    ]);
    expect(rows[1]?.latest).toBe('No output reported');
  });
});

describe('stageRows with a stage waiting for the person', () => {
  const attention = attentionFor('review', 'trust_required');

  it('puts that stage first and marks it', () => {
    const rows = stageRows(STAGES, RUNNING, { attention });

    expect(rows.map((row) => row.name)).toEqual(['review', 'draft']);
    expect(rows.map((row) => row.waiting)).toEqual([true, false]);
  });

  it('keeps the run order of the stages behind it', () => {
    const three = [...STAGES, { name: 'docs', agent: 'k-product-manager' }];
    const rows = stageRows(three, undefined, {
      attention: attentionFor('review', 'trust_required'),
    });

    expect(rows.map((row) => row.name)).toEqual(['review', 'draft', 'docs']);
  });

  it.each([
    ['gate_waiting', 'waiting for you'],
    ['gate_unverified', 'waiting for a person'],
  ] as const)(
    'gives the waiting row the words of the reason %s, and no other row any',
    (reason, pill) => {
      const rows = stageRows(STAGES, RUNNING, {
        attention: attentionFor('review', reason),
      });

      expect(rows.map((row) => row.pill)).toEqual([pill, undefined]);
    },
  );

  it('marks nothing when nothing is waiting', () => {
    const rows = stageRows(STAGES, RUNNING);

    expect(rows.every((row) => !row.waiting)).toBe(true);
  });
});
