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
 * What stands where a stage's state would, for a stage no event of the run
 * named while the run is read against a file it did not use. Whether such a
 * stage ran, or was in that run at all, is not something the page can know:
 * this version of the API keeps no workflow for a past run.
 */
export const STATE_NOT_REPORTED =
  'This run reported nothing for this stage, and the API does not keep the file it used.';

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
