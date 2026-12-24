// SPDX-License-Identifier: Apache-2.0
import { UNVERIFIED_KIND } from './gate-rules';
import type { FollowedRun } from './run-follow';

/**
 * Why a run is waiting for the person.
 *
 * `trust_required`: the server refused the start because the recipe is not
 * trusted, and only a person can trust it, in a terminal.
 *
 * `gate_waiting`: a human-gate stage (`human_review` or `human_input`) holds the run until
 * a person answers it. A new reason is a member here and a row in `WORDS`
 * below. Everything that draws the pattern (the ribbon on the card, the row
 * at the top of the Stages list, the notice in the floor bar and the one
 * announcement) is keyed by the stage and the reason and needs no change.
 * The gate's own Approve and Reject are in the stage panel, not here.
 */
export type AttentionReason =
  'trust_required' | 'gate_waiting' | 'gate_unverified';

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
  gate_waiting: {
    pill: 'waiting for you',
    sentence: 'This run is waiting for a person: open the gate',
    action: 'Open the gate',
  },
  // A gate whose form the server could not give: there is nothing here to answer, only to read.
  gate_unverified: {
    pill: 'waiting for a person',
    sentence:
      'This run is waiting for a person, and this page has no form for it: open the stage',
    action: 'Open the stage',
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
 * Whether a gate that waits is offered for an answer: the page has the answer call, the run is still followed (the
 * page learns what becomes of the stage only then) and it has not ended. The mark, the notice, the announcement and the
 * form all follow this, and nothing else decides it. That the run takes its answers elsewhere (`answer_open` false) is
 * not part of it: the events do not say, so the form says it once it has read the stage.
 */
export function gateOffered(
  answerServed: boolean,
  followKind: string,
  runGoing: boolean,
): boolean {
  return answerServed && followKind === 'following' && runGoing;
}

/**
 * The stage of a run that waits for a person, where this page has the answer call to open it with. Its words hold when
 * the run takes its answers elsewhere, which the events do not say: the form says so once it has read the stage. A
 * run that has ended has none.
 */
export function gateAttention(
  run: FollowedRun | undefined,
  canAnswer: boolean,
): Attention | undefined {
  const stage =
    canAnswer && run?.outcome === undefined
      ? run?.stages.find((candidate) => candidate.waiting === true)
      : undefined;
  return stage === undefined
    ? undefined
    : attentionFor(
        stage.name,
        stage.kind === UNVERIFIED_KIND ? 'gate_unverified' : 'gate_waiting',
      );
}

/**
 * What is said of a stage that waits for a person: the sentence of its reason and the stage with its pass, so a gate
 * that follows another, or comes round again in a loop, says something new.
 */
export function gateAnnouncement(
  attention: Attention,
  run: FollowedRun | undefined,
): string {
  const pass =
    run?.stages.find((stage) => stage.name === attention.stage)?.iteration ?? 1;
  return `${attention.sentence} (${attention.stage}${pass > 1 ? `, pass ${pass}` : ''})`;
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
