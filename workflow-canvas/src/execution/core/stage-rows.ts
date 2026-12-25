// SPDX-License-Identifier: Apache-2.0
import { formatElapsed } from './run-progress';
import { stageReported, type FollowedRun } from './run-follow';
import { stageElapsedMs, type StageSpans } from './stage-clock';
import { doingNowText, stageStateWord } from './stage-detail';
import { isWaitingStage, type Attention } from './attention';

/** The stage of a recipe a row is about: its name and the agent that runs it. */
export interface RowStage {
  readonly name: string;
  readonly agent: string;
}

/** One row of the Stages list. */
export interface StageRow {
  readonly name: string;
  /** The agent that runs it, which gives the row its kind icon. */
  readonly agent: string;
  /** Where the stage is, in the words the rest of the run view uses. */
  readonly word: string;
  /** The latest line of its output while it works, or else where it is. */
  readonly latest: string;
  /** How long it has been at work; absent for a stage with no span. */
  readonly elapsed?: string;
  /**
   * The state the row is coloured by. `none` is a recipe with no run behind
   * it, and `unknown` a stage no event of the run named while the run is read
   * against a file it did not use.
   */
  readonly state:
    'none' | 'pending' | 'running' | 'passed' | 'blocked' | 'unknown';
  /** True for the stage that is waiting for the person. */
  readonly waiting: boolean;
  /** With `waiting`: the words of the mark, from the reason the stage waits for, as the ribbon of its card has them. */
  readonly pill?: string;
}

// What a row says before there is a run. The card of the same stage says the
// same thing, so the drawing and the list never disagree.
const NO_RUN_WORD = 'No run yet';
const NOTHING_RUN = 'Nothing has run yet';

// What a row says for a stage the run named in no event, drawn against a file
// that is not the run's own. The same words as that stage's card.
const NOT_REPORTED_WORD = 'Not reported';
const NO_OUTPUT_REPORTED = 'No output reported';

/**
 * One row per stage of the recipe, in run order, with the stage that is
 * waiting for the person moved to the front: that row is what a person opens
 * the list for, so it is the first thing in it.
 *
 * Everything in a row comes from what the contract already gives: the stage
 * states, their times and the `console` lines of the run's events, timed by
 * `stage-clock.ts`. Nothing here is fetched.
 */
export function stageRows(
  stages: readonly RowStage[],
  run: FollowedRun | undefined,
  {
    runFinished = false,
    ofThisRun = true,
    spans = {},
    nowMs = 0,
    attention,
    outputUnreported = false,
  }: {
    /** Whether the server reports no stage output. */
    readonly outputUnreported?: boolean;
    readonly runFinished?: boolean;
    /** Whether the stages drawn are the ones the run used. */
    readonly ofThisRun?: boolean;
    readonly spans?: StageSpans;
    readonly nowMs?: number;
    /** The stage waiting for the person, when one is. */
    readonly attention?: Attention | undefined;
  } = {},
): readonly StageRow[] {
  const rows = stages.map((stage) => {
    const waiting = isWaitingStage(attention, stage.name);
    const mark = waiting && attention ? { pill: attention.pill } : {};
    const followed = run?.stages.find((each) => each.name === stage.name);
    if (run === undefined || followed === undefined) {
      return {
        name: stage.name,
        agent: stage.agent,
        word: NO_RUN_WORD,
        latest: NOTHING_RUN,
        state: 'none' as const,
        waiting,
        ...mark,
      };
    }
    if (!ofThisRun && !stageReported(run, stage.name)) {
      return {
        name: stage.name,
        agent: stage.agent,
        word: NOT_REPORTED_WORD,
        latest: NO_OUTPUT_REPORTED,
        state: 'unknown' as const,
        waiting,
        ...mark,
      };
    }
    const elapsed = stageElapsedMs(spans, stage.name, nowMs);
    return {
      name: stage.name,
      agent: stage.agent,
      word: stageStateWord(followed.status, runFinished),
      latest: doingNowText(followed, runFinished, outputUnreported),
      ...(elapsed === undefined ? {} : { elapsed: formatElapsed(elapsed) }),
      state: followed.status,
      waiting,
      ...mark,
    };
  });
  // A stable partition, so the rest of the list keeps the run order of the
  // file: a person reads the list to see where the run is.
  return [
    ...rows.filter((row) => row.waiting),
    ...rows.filter((row) => !row.waiting),
  ];
}
