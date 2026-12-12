// SPDX-License-Identifier: Apache-2.0
import type { WorkflowView } from '../../api/types';
import { blockedText, type ReasonSentence } from './stage-detail';
import { stageDeclared } from './stage-panel';
import {
  stageReported,
  strayStages,
  type FollowedRun,
  type FollowedStage,
} from './run-follow';

/**
 * What the floor says above a drawing that is not the run's own file. A run
 * the page did not start is drawn against the file as it is saved now when
 * the server does not serve `GET /api/runs/{id}/workflow`, kept no copy for
 * that run, kept one it now rejects, or the read of it failed.
 */
export const FILE_NOT_OF_RUN =
  'This is the recipe as it is saved now. The page could not get the file this run used, so a stage this run never named is marked as one it reported nothing of.';

/**
 * What the floor says above the run's own file when the server says the file
 * saved now is not that one. The server also says so when it could not
 * compare the two, so the sentence claims no more than that.
 */
export const FILE_CHANGED_SINCE_RUN =
  'This is the recipe this run used. The one saved now is different, or could not be compared with it.';

// The stages the run's events named that the drawing does not have. A save
// that took a stage out of the file leaves the run that ran it with nowhere
// to be drawn, and the floor says so rather than leaving it out in silence.
function strayStageNote(run: FollowedRun): string | undefined {
  const stray = strayStages(run);
  if (stray.length === 0) return undefined;
  return `This run also reported stages the file no longer has: ${stray.join(', ')}.`;
}

/**
 * What the floor says above the drawing of `run` when the file drawn is not
 * the one that run used, or is the run's own and `changed` says the saved
 * file is not. `undefined` for the run's own file otherwise, and when there
 * is no run to draw.
 */
export function runFileNote(
  run: FollowedRun | undefined,
  ofThisRun: boolean,
  changed = false,
): string | undefined {
  if (run === undefined) return undefined;
  if (ofThisRun) return changed ? FILE_CHANGED_SINCE_RUN : undefined;
  const stray = strayStageNote(run);
  return stray === undefined ? FILE_NOT_OF_RUN : `${FILE_NOT_OF_RUN} ${stray}`;
}

/**
 * The stage whose detail the run floor shows: the one the person picked
 * while the run still has it, else the stage at work, else the one that
 * stopped the run, else the first stage the run named, else the first.
 * `undefined` for a run with no stages.
 */
export function shownStage(
  run: FollowedRun,
  picked: string | undefined,
): FollowedStage | undefined {
  const { stages } = run;
  return (
    stages.find((stage) => stage.name === picked) ??
    stages.find((stage) => stage.status === 'running') ??
    stages.find((stage) => stage.status === 'blocked') ??
    stages.find((stage) => stageReported(run, stage.name)) ??
    stages[0]
  );
}

/** The most reported paths the end-of-run line names before it counts the rest. */
export const END_PATHS_SHOWN = 5;

function pathsText(paths: readonly string[]): string {
  if (paths.length === 0) return '';
  const shown = paths.slice(0, END_PATHS_SHOWN).join(', ');
  const more = paths.length - END_PATHS_SHOWN;
  return more > 0
    ? ` Paths reported: ${shown} and ${more} more.`
    : ` Paths reported: ${shown}.`;
}

/**
 * The line that says how `run` ended: how many stages passed and the paths
 * they reported, or the stage that halted it and why. The count, and the
 * files or checks a halt names from the file, are left out when `workflow`
 * is not the run's own file. `undefined` until a `run_finished` event is read.
 */
export function runEndText(
  run: FollowedRun | undefined,
  workflow: WorkflowView,
  ofThisRun: boolean,
  reasonSentence: ReasonSentence,
): string | undefined {
  if (run?.outcome === undefined) return undefined;
  if (run.outcome.status === 'passed') {
    const passed = run.stages.filter((stage) => stage.status === 'passed');
    const count = passed.length === 1 ? '1 stage' : `${passed.length} stages`;
    const head = ofThisRun ? `Run passed with ${count}.` : 'Run passed.';
    const paths = [...new Set(passed.flatMap((stage) => stage.outputs ?? []))];
    return head + pathsText(paths);
  }
  const stopped = run.stages.find((stage) => stage.status === 'blocked');
  if (stopped === undefined) return 'Run halted.';
  const why = blockedText(
    stopped,
    reasonSentence,
    ofThisRun ? stageDeclared(workflow, stopped.name) : undefined,
  );
  return `Run halted at ${stopped.name}. ${why}`;
}
