// SPDX-License-Identifier: Apache-2.0
import { parseView } from '../api/parse';
import type { ValidatePort } from '../designer-view/yaml-draft';
import type { RunSource } from './run-source';

/** The answer of `GET /api/runs/{id}/workflow`. */
export interface RunWorkflowAnswer {
  /** The exact text the run started from. */
  readonly text: string;
  /**
   * Whether the server says the file saved now is not that text, or could
   * not compare the two.
   */
  readonly changed: boolean;
}

/**
 * Reads the text a run started from, as `GET /api/runs/{id}/workflow` gives
 * it. It rejects on any refusal, `workflow_not_kept` included, and when its
 * signal aborts.
 */
export type ReadRunWorkflow = (
  runId: string,
  signal: AbortSignal,
) => Promise<RunWorkflowAnswer>;

/** The file a run used, as the server kept it, ready to draw. */
export interface RunCopy {
  readonly source: RunSource;
  /** The `changed` of the server's answer. */
  readonly changed: boolean;
}

/**
 * Reads the copy a run kept of its workflow and checks it for a drawing.
 * The answer is text only, so the view to draw comes from `validate`. A copy
 * the server now rejects has no view, and gives `undefined`. A failed read
 * or check rejects.
 */
export async function readRunCopy(
  read: ReadRunWorkflow,
  validate: ValidatePort,
  runId: string,
  signal: AbortSignal,
): Promise<RunCopy | undefined> {
  const { text, changed } = await read(runId, signal);
  // shortcut: the check has no name, so it is the root's. A copy of another
  // workflow that names itself fails it and the page falls back. Upgrade when
  // the server can check a run's copy as that run's workflow.
  const checked = await validate({ text }, signal);
  const view = parseView(checked.view);
  return view === null ? undefined : { source: { view, text }, changed };
}
