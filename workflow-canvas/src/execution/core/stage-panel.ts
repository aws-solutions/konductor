// SPDX-License-Identifier: Apache-2.0
import type { LineRange, WorkflowView } from '../../api/types';

/** One output a stage declares: the name it is read by, and its path. */
export interface DeclaredOutput {
  readonly name: string;
  readonly path: string;
}

/**
 * What the Run view's panel shows about a stage from the saved file: the keys
 * of its `agent` stage, the outputs it declares, and the lines it takes up in
 * the file.
 */
export interface StagePanelView {
  readonly agent: string;
  readonly harness: string;
  /** The outputs the stage declares, in the order of the file. */
  readonly outputs: readonly DeclaredOutput[];
  /** The lines of the file the stage takes up; absent for a stage with none. */
  readonly range?: LineRange;
}

/**
 * The keys of `stage` as `view` has them, or `undefined` for a stage `view`
 * does not have. `view` is the source the Run view draws: the file kept for a
 * run this page started, which a later save cannot change, or the file as it
 * is saved now for a run it joined or took up again, whose own file the API
 * does not give. A stage is missing from the second when a save took it out,
 * and from either when the run's events name a stage the file never had.
 *
 * The run reports no output of its own, so the outputs here are the ones the
 * file declares. Whether a run produced each of them is a server dependency
 * and not in this version of the contract.
 */
export function stagePanelView(
  view: WorkflowView,
  stage: string,
  harness: string,
): StagePanelView | undefined {
  const found = view.stages.find((candidate) => candidate.name === stage);
  if (!found) return undefined;
  return {
    agent: found.agent,
    harness,
    outputs: Object.entries(found.outputs ?? {}).map(([name, path]) => ({
      name,
      path,
    })),
    ...(found.range === undefined ? {} : { range: found.range }),
  };
}
