// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { attentionFor, isWaitingStage } from './attention';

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
