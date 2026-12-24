// SPDX-License-Identifier: Apache-2.0
import { gateKindOf } from '../../api/types';
import { shownLines, type FollowedStage } from './run-follow';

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
 * What the stage is doing now: the latest line its harness printed while the
 * stage is at work, or else where the stage is in the run. Once a stage has
 * ended its last line says nothing of what it is doing, so its state does.
 * On a server that reports no output, a stage at work is not said to be
 * about to print.
 */
export function doingNowText(
  stage: FollowedStage,
  runFinished: boolean,
  outputUnreported = false,
): string {
  switch (stage.status) {
    case 'pending':
      return runFinished ? 'It did not run.' : 'Waiting its turn.';
    case 'running':
      if (runFinished) return 'It was at work when the run ended.';
      return (
        // A typed message's own `[input]` lines are the person's words, not the agent's.
        shownLines(stage).findLast(
          (line) =>
            line.text !== '[input]' && !line.text.startsWith('[input] '),
        )?.text ??
        (outputUnreported
          ? 'At work.'
          : 'Started, and has printed nothing yet.')
      );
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

/** What stands for a gate that failed with no line from the server. */
export const GATE_FAILED =
  'The run ended or was interrupted while the gate waited for a person.';

/** Why a gate failed: the line the server gave, or else one plain sentence. */
export function gateFailedText(detail: string | undefined): string {
  return detail === undefined || detail.trim() === '' ? GATE_FAILED : detail;
}

/** What the file declares for a stage, for naming in why it stopped. */
export interface StageDeclared {
  /** The paths of the outputs it declares, in the order of the file. */
  readonly outputs: readonly string[];
  /** The check ids its `done_when` names, in the order of the file. */
  readonly checks: readonly string[];
  /** The file declares a stage that waits for a person. */
  readonly gate?: true;
}

/**
 * Whether the stage is a gate: it waits, or the run or the file the run used
 * says so. A read may come after the run has ended, so the file is a second
 * place to learn the kind.
 */
export function stageIsGate(
  stage: FollowedStage,
  declared?: StageDeclared,
): boolean {
  return (
    stage.waiting === true ||
    gateKindOf(stage) !== undefined ||
    declared?.gate === true
  );
}

// The server says which reason, not which file or check, so with more than
// one candidate the sentence names them all.
function candidates(kind: string, items: readonly string[]): string {
  return items.length === 1
    ? ` The ${kind} is ${items[0]}.`
    : ` The ${kind} is one of these: ${items.join(', ')}.`;
}

function declaredText(reason: string, declared: StageDeclared): string {
  const { outputs, checks } = declared;
  if (reason === 'OUTPUT_MISSING' || reason === 'OUTPUT_UNCHANGED') {
    return outputs.length === 0 ? '' : candidates('file', outputs);
  }
  if (reason === 'CHECK_FAILED') {
    return checks.length === 0 ? '' : candidates('check', checks);
  }
  return '';
}

/**
 * Why a blocked stage stopped the run: the sentence for its reason, or the
 * code itself when the sentence is not known, as a later release may add
 * codes. With `declared`, an output or check reason also names the files or
 * checks the stage declares. `undefined` for a stage that is not blocked.
 */
export function blockedText(
  stage: FollowedStage,
  reasonSentence: ReasonSentence,
  declared?: StageDeclared,
): string | undefined {
  if (stage.status !== 'blocked') return undefined;
  if (stage.reason === undefined) return 'The stage stopped the run.';
  if (stage.reason === 'SESSION_FAILED' && stageIsGate(stage, declared)) {
    return gateFailedText(stage.detail);
  }
  return (
    reasonText(stage.reason, reasonSentence, declared) ??
    `The stage stopped the run with the reason ${stage.reason}.`
  );
}

/**
 * The sentence for `reason`, with the files or checks `declared` names for
 * it, or `undefined` for a code it has no sentence for.
 */
export function reasonText(
  reason: string,
  reasonSentence: ReasonSentence,
  declared?: StageDeclared,
): string | undefined {
  const sentence = reasonSentence(reason);
  if (sentence === undefined) return undefined;
  return declared === undefined
    ? sentence
    : sentence + declaredText(reason, declared);
}
