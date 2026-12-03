// SPDX-License-Identifier: Apache-2.0

/**
 * Why a run is waiting for the person.
 *
 * `trust_required` is the only one this release has: the server refused the
 * start because the recipe is not trusted, and only a person can trust it, in
 * a terminal.
 *
 * The next one is a human-gate stage (`review` or `input`): the run stops at
 * that stage until a person answers it. Adding it is a member here and a row
 * in `WORDS` below; everything that draws the pattern — the ribbon on the
 * card, the row at the top of the Stages list, the notice in the floor bar
 * and the one announcement, is keyed by the stage and the reason and needs
 * no change. The gate's own Approve and Reject are not part of this pattern
 * and are not built.
 */
export type AttentionReason = 'trust_required';

/** What a stage waiting for the person shows, in its three places. */
export interface Attention {
  /** The stage the person is being asked about. */
  readonly stage: string;
  readonly reason: AttentionReason;
  /** The ribbon on that stage's card, and the mark on its row. */
  readonly pill: string;
  /** What the notice in the floor bar says. */
  readonly sentence: string;
  /** The words on the notice's button, which opens what answers it. */
  readonly action: string;
}

/**
 * The words of each reason. One row per reason, so the pattern reads the same
 * wherever it is drawn and a new reason is a new row.
 */
const WORDS: Readonly<
  Record<AttentionReason, Omit<Attention, 'stage' | 'reason'>>
> = {
  trust_required: {
    pill: 'waiting for you',
    sentence: 'This recipe is waiting for you: trust it to run',
    action: 'Trust this recipe',
  },
};

/** What `stage` waiting on `reason` shows. */
export function attentionFor(
  stage: string,
  reason: AttentionReason,
): Attention {
  return { stage, reason, ...WORDS[reason] };
}

/**
 * Whether `stage` is the one being waited on. The pattern marks one stage at
 * a time: a run stops at the first thing that needs a person, so a second
 * would be a run that carried on past the first.
 */
export function isWaitingStage(
  attention: Attention | undefined,
  stage: string,
): boolean {
  return attention?.stage === stage;
}
