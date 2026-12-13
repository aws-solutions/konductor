// SPDX-License-Identifier: Apache-2.0
import type { FollowedStage } from './run-follow';

/**
 * The sentence for a reason code of a blocked stage, or `undefined` for a
 * code it does not know.
 */
export type ReasonSentence = (code: string) => string | undefined;

/**
 * The word for where a stage is. Running, Passed and Blocked name the
 * spec's stage states `running`, `passed` and `blocked`. A `pending` stage is
 * Queued, or Not run once the run has finished, as it will not start. A stage
 * that was running when the run ended is Not finished: the run is over and no
 * last word for the stage came.
 */
export function stageStateWord(
  status: FollowedStage['status'],
  runFinished: boolean,
): string {
  switch (status) {
    case 'pending':
      return runFinished ? 'Not run' : 'Queued';
    case 'running':
      return runFinished ? 'Not finished' : 'Running';
    case 'passed':
      return 'Passed';
    case 'blocked':
      return 'Blocked';
  }
}

/**
 * What the stage is doing now: the latest line its harness printed, or, for a
 * stage that has printed none, where the stage is in the run. The run streams
 * `console` events and nothing finer, so the latest line is the whole of what
 * the page can say a stage is doing. On a server that reports no output, a
 * stage at work is not said to be about to print.
 */
export function doingNowText(
  stage: FollowedStage,
  runFinished: boolean,
  outputUnreported = false,
): string {
  // A typed message's own `[input]` lines are the person's words, not the agent's.
  const latest = stage.console.findLast(
    (line) => line.text !== '[input]' && !line.text.startsWith('[input] '),
  );
  if (latest !== undefined) return latest.text;
  switch (stage.status) {
    case 'pending':
      return runFinished ? 'It did not run.' : 'Waiting its turn.';
    case 'running':
      if (runFinished) return 'It was at work when the run ended.';
      return outputUnreported
        ? 'At work.'
        : 'Started, and has printed nothing yet.';
    case 'passed':
      return 'Finished.';
    case 'blocked':
      return 'It stopped the run.';
  }
}

/**
 * What stands where a stage's state would, for a stage no event of the run
 * named while the run is read against a file it did not use. Whether such a
 * stage ran, or was in that run at all, is not something the page can know
 * without the file the run used, which the server did not give it.
 */
export const STATE_NOT_REPORTED =
  'This run reported nothing for this stage, and the page could not get the file it used.';

/**
 * Why a blocked stage stopped the run: the sentence for its reason, or the
 * code itself when the sentence is not known, as a later release may add
 * codes. `undefined` for a stage that is not blocked.
 */
export function blockedText(
  stage: FollowedStage,
  reasonSentence: ReasonSentence,
): string | undefined {
  if (stage.status !== 'blocked') return undefined;
  if (stage.reason === undefined) return 'The stage stopped the run.';
  return (
    reasonSentence(stage.reason) ??
    `The stage stopped the run with the reason ${stage.reason}.`
  );
}
