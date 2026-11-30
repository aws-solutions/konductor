// SPDX-License-Identifier: Apache-2.0
import {
  stageReported,
  strayStages,
  type FollowedRun,
  type FollowedStage,
} from './run-follow';

/**
 * What the floor says above a drawing that is not the run's own file. This
 * version of the API keeps no workflow for a run: `GET /api/runs` gives a
 * run's id, start, status and goal, and its events give stage names and
 * states, so a run the page did not start can only be drawn against the file
 * as it is saved now.
 */
export const FILE_NOT_OF_RUN =
  'This is the workflow as it is saved now. The API does not keep the file a run used, so a stage this run never named is marked as one it reported nothing of.';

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
 * the one that run used, or `undefined` when it is the run's own file or
 * there is no run to draw.
 */
export function runFileNote(
  run: FollowedRun | undefined,
  ofThisRun: boolean,
): string | undefined {
  if (ofThisRun || run === undefined) return undefined;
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
