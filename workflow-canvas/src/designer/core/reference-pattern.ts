// SPDX-License-Identifier: Apache-2.0

/**
 * An output reference in a prompt, `{stage.output}`, as the engine reads one.
 * The order check and a rename build their pattern from it. The graph core
 * may import nothing outside itself, so `graph/build-graph.ts` keeps its own
 * copy of the same pattern.
 */
export const REFERENCE_SOURCE = String.raw`\{([a-z0-9][a-z0-9-]*)\.([a-z][a-z0-9-]*)\}`;

/** A fresh global pattern for `{stage.output}`: group 1 the stage, 2 the output. */
export function referencePattern(): RegExp {
  return new RegExp(REFERENCE_SOURCE, 'g');
}
