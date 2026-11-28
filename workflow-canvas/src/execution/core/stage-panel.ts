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
 * The keys of `stage` as the saved file has them, or `undefined` for a stage
 * the file does not have: a run follows the file it was started from, and a
 * save since then can have taken a stage out.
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
