// SPDX-License-Identifier: Apache-2.0
import { useCallback, useMemo, type ReactNode } from 'react';
import { floorSummary } from '../canvas/FloorBar';
import { WorkflowCanvas } from '../canvas/WorkflowCanvas';
import { buildGraph, stageNodeId, type WorkflowSpec } from '../graph';

/**
 * The drawing of the workflow in Run mode: the same cards and run-order
 * edges as Design, with the state, the bar and the last console lines of each
 * stage on its card. Nothing in it can be edited: there is no components
 * tray, no dragging and no link handle, the intent shows its counts as text,
 * and an output link is drawn but cannot be picked or deleted. A stage can
 * still be picked, which opens its detail beside the drawing.
 *
 * The floor bar above it reads the file and what it holds, carries whatever
 * the view adds to it, and offers Fit. Undo and Redo are left out because
 * there is no draft to step, and so is the flow check: it checks the text
 * being edited in Design, which neither Run nor the Runs place holds.
 */
export function RunDrawing({
  spec,
  harness,
  picked,
  onPick,
  floorControls,
  floorBelow,
}: {
  /** The workflow with each stage's run state, from `runDrawingSpec`. */
  spec: WorkflowSpec;
  /** The harness that runs the stages, shown on each card. */
  harness: string;
  /** The name of the picked stage, when one is. */
  picked: string | undefined;
  /** Takes the name of the stage that was picked in the drawing. */
  onPick: (name: string) => void;
  /** What the view puts on the floor bar beside Fit, such as its checks count. */
  floorControls?: ReactNode;
  /** The second row of the floor bar, such as how far the run has got. */
  floorBelow?: ReactNode;
}) {
  const graph = useMemo(() => buildGraph(spec, harness), [spec, harness]);
  const names = useMemo(
    () => new Map(spec.stages.map((stage) => [stageNodeId(stage.name), stage])),
    [spec.stages],
  );
  const onSelect = useCallback(
    (nodeId: string) => {
      const stage = names.get(nodeId);
      if (stage) onPick(stage.name);
    },
    [names, onPick],
  );
  return (
    <WorkflowCanvas
      graph={graph}
      // A run is watched by its cards, so every one of them stays in sight.
      fitWhole
      floor={{
        file: spec.name,
        summary: floorSummary(graph),
        ...(floorControls === undefined ? {} : { controls: floorControls }),
        ...(floorBelow === undefined ? {} : { below: floorBelow }),
      }}
      selection={{
        selectedId: picked === undefined ? undefined : stageNodeId(picked),
        // Choosing a stage here opens what it is doing, never an editor, and
        // the keyboard instructions of the canvas say so.
        opens: 'detail',
        onSelect,
      }}
    />
  );
}
