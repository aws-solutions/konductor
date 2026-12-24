// SPDX-License-Identifier: Apache-2.0
import { gateKindOf, type LineRange, type WorkflowView } from '../../api/types';
import type { StageDeclared } from './stage-detail';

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
 * The outputs here are the ones the file declares. The paths a run reported
 * for a passed stage are on the stage itself, as `applyRunEvents` keeps it.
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

/** The passes a loop takes when the file sets no `max_iterations`. */
const DEFAULT_PASSES = 3;

/**
 * The most passes of the loop whose body holds `stage`: from the entry its
 * tail names to the tail, in the order of the file. `undefined` for a stage
 * in no body.
 */
export function stageLoopPasses(
  view: WorkflowView,
  stage: string,
): number | undefined {
  const at = view.stages.findIndex(({ name }) => name === stage);
  if (at < 0) return undefined;
  for (const [tail, candidate] of view.stages.entries()) {
    if (candidate.on_fail === undefined || tail < at) continue;
    const entry = view.stages.findIndex(
      ({ name }) => name === candidate.on_fail,
    );
    if (entry >= 0 && entry <= at) {
      return candidate.max_iterations ?? DEFAULT_PASSES;
    }
  }
  return undefined;
}

/**
 * The output paths and `done_when` ids that `view` declares for `stage`, or
 * `undefined` for a stage it does not have.
 */
export function stageDeclared(
  view: WorkflowView,
  stage: string,
): StageDeclared | undefined {
  const found = view.stages.find((candidate) => candidate.name === stage);
  if (!found) return undefined;
  return {
    outputs: Object.values(found.outputs ?? {}),
    checks: found.done_when ?? [],
    ...(gateKindOf(found) === undefined ? {} : { gate: true as const }),
  };
}
