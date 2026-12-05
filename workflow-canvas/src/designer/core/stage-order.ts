// SPDX-License-Identifier: Apache-2.0

/** What the order check reads of a stage. */
export interface OrderedStage {
  readonly id: string;
  readonly name: string;
  readonly prompt: string;
  readonly outputs?: readonly { readonly name: string }[];
}

/**
 * An output reference in a prompt, as `{stage.output}`. It is the same shape
 * the drawing reads its data links from, so a reference the drawing draws as
 * a link is one this finds.
 */
const REFERENCE = /\{([a-z0-9][a-z0-9-]*)\.([a-z][a-z0-9-]*)\}/g;

/**
 * `stages` with the one at `from` at `to`, counting both in the list as it
 * stands. The list is returned as it was when either place is outside it or
 * they are the same.
 */
export function movedStages<T>(
  stages: readonly T[],
  from: number,
  to: number,
): readonly T[] {
  const last = stages.length - 1;
  if (from < 0 || from > last || to < 0 || to > last || from === to) {
    return stages;
  }
  const moved = [...stages];
  moved.splice(to, 0, ...moved.splice(from, 1));
  return moved;
}

/**
 * The place a stage lands on to run right after another one, counting places
 * in the list as it would stand after the move. A stage moving down the list
 * leaves one place fewer above it, so it lands one place lower than the stage
 * it is put after.
 */
export function placeAfter(from: number, after: number): number {
  return after + 1 > from ? after : after + 1;
}

/** Where the stage with this id is, or -1. */
export function placeOf(stages: readonly OrderedStage[], id: string): number {
  return stages.findIndex((stage) => stage.id === id);
}

/**
 * Why this order cannot stand: a stage reads an output of a stage that would
 * come after it, and a run reads a stage's output only once that stage has
 * run. `undefined` when every reference still points back.
 *
 * A stage may name its own outputs: the format allows a reference to the same
 * stage or to an earlier one, and the drawing draws a link forward only. A
 * self-reference therefore stands wherever that stage goes, and it never
 * blocks a move of any other stage either.
 *
 * Only a reference to an output its stage declares counts. A reference to
 * something no stage produces is already going nowhere, and moving a stage
 * neither makes that worse nor better.
 */
export function orderBlocker(
  stages: readonly OrderedStage[],
): string | undefined {
  const places = new Map(stages.map((stage, at) => [stage.name, at]));
  const declared = new Map(
    stages.map((stage) => [
      stage.name,
      new Set((stage.outputs ?? []).map((output) => output.name)),
    ]),
  );
  for (const [at, stage] of stages.entries()) {
    for (const [, name, output] of stage.prompt.matchAll(REFERENCE)) {
      const source = places.get(name!);
      if (source === undefined || source <= at) continue;
      if (!declared.get(name!)?.has(output!)) continue;
      return (
        `\`${stage.name}\` reads \`{${name}.${output}}\`, and after this ` +
        `move \`${name}\` would come after it. ` +
        'A stage can read only its own outputs and those of a stage before it.'
      );
    }
  }
  return undefined;
}
