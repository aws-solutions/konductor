// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  attentionFor,
  gateAnnouncement,
  gateAttention,
  gateOffered,
  isWaitingStage,
} from './attention';
import { applyRunEvents, startFollowing } from './run-follow';

describe('attentionFor', () => {
  it('names the stage and the reason it is waiting on', () => {
    const attention = attentionFor('draft', 'trust_required');

    expect(attention.stage).toBe('draft');
    expect(attention.reason).toBe('trust_required');
  });

  it('gives the three places their words from the one row of the reason', () => {
    const attention = attentionFor('draft', 'trust_required');

    expect(attention.pill).toBe('waiting for you');
    expect(attention.sentence).toBe(
      'This recipe is waiting for you: trust it to run',
    );
    expect(attention.action).toBe('Trust this recipe');
  });

  it('says the same thing for every stage, since the reason carries the words', () => {
    const first = attentionFor('draft', 'trust_required');
    const second = attentionFor('review', 'trust_required');

    expect(second.pill).toBe(first.pill);
    expect(second.sentence).toBe(first.sentence);
    expect(second.action).toBe(first.action);
  });
});

describe('attentionFor a gate the server could not check', () => {
  it('asks for no answer: it says the page has no form and offers to open the stage', () => {
    const waiting = attentionFor('review', 'gate_waiting');
    const unverified = attentionFor('review', 'gate_unverified');

    expect(unverified.pill).toBe('waiting for a person');
    expect(unverified.sentence).toBe(
      'This run is waiting for a person, and this page has no form for it: open the stage',
    );
    expect(unverified.action).toBe('Open the stage');
    expect(unverified.sentence).not.toBe(waiting.sentence);
    expect(unverified.action).not.toBe(waiting.action);
  });
});

describe('isWaitingStage', () => {
  const attention = attentionFor('draft', 'trust_required');

  it('marks the stage being waited on', () => {
    expect(isWaitingStage(attention, 'draft')).toBe(true);
  });

  it('marks no other stage', () => {
    expect(isWaitingStage(attention, 'review')).toBe(false);
  });

  it('marks nothing when nothing is waiting', () => {
    expect(isWaitingStage(undefined, 'draft')).toBe(false);
  });
});

describe('gateAttention', () => {
  const ORDER = ['draft', 'approve'];
  const waiting = applyRunEvents(startFollowing(ORDER), [
    { seq: 1, type: 'stage_state', stage: 'draft', status: 'passed' },
    {
      seq: 2,
      type: 'stage_state',
      stage: 'approve',
      status: 'running',
      waiting: true,
      wait_ends_at: '2026-10-24T05:12:05Z',
    },
  ]);

  it('names the stage that waits for a person, with the words of its reason', () => {
    expect(gateAttention(waiting, true)).toMatchObject({
      stage: 'approve',
      reason: 'gate_waiting',
      pill: 'waiting for you',
      action: 'Open the gate',
    });
  });

  it('asks for no answer for a waiting stage the server sent as unknown, with no form to open', () => {
    const unchecked = {
      ...waiting,
      stages: waiting.stages.map((stage) =>
        stage.name === 'approve' ? { ...stage, kind: 'unknown' } : stage,
      ),
    };

    expect(gateAttention(unchecked, true)).toMatchObject({
      stage: 'approve',
      reason: 'gate_unverified',
      action: 'Open the stage',
    });
  });

  it('names none for a run with no waiting stage, no run, or an ended run', () => {
    expect(gateAttention(undefined, true)).toBeUndefined();
    expect(gateAttention(startFollowing(ORDER), true)).toBeUndefined();
    expect(
      gateAttention(
        { ...waiting, outcome: { status: 'halted' } } as never,
        true,
      ),
    ).toBeUndefined();
  });

  it('names none when the page has no answer call to open it with', () => {
    expect(gateAttention(waiting, false)).toBeUndefined();
  });
});

describe('gateOffered', () => {
  const KINDS = ['idle', 'following', 'finished', 'failed', 'session_lost'];

  it.each(
    KINDS.flatMap((kind) =>
      [true, false].flatMap((served) =>
        [true, false].map((going) => ({ kind, served, going })),
      ),
    ),
  )(
    'with the answer call $served, a follow that is $kind and a run going $going',
    ({ kind, served, going }) => {
      expect(gateOffered(served, kind, going)).toBe(
        served && kind === 'following' && going,
      );
    },
  );
});

describe('gateAnnouncement', () => {
  const ask = (stage: string, iteration?: number) =>
    applyRunEvents(startFollowing(['review', 'scope']), [
      {
        seq: 1,
        type: 'stage_state',
        stage,
        status: 'running',
        waiting: true,
        wait_ends_at: '2026-10-24T05:12:05Z',
        ...(iteration === undefined ? {} : { iteration }),
      },
    ]);

  it('says something new for a gate that follows another, and for another pass of a gate', () => {
    const say = (run: ReturnType<typeof ask>) =>
      gateAnnouncement(gateAttention(run, true)!, run);

    expect(say(ask('review'))).toBe(
      'This run is waiting for a person: open the gate (review)',
    );
    expect(say(ask('scope'))).not.toBe(say(ask('review')));
    expect(say(ask('review', 2))).toBe(
      'This run is waiting for a person: open the gate (review, pass 2)',
    );
  });
});
