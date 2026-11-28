// SPDX-License-Identifier: Apache-2.0
import { useCallback, useMemo } from 'react';
import { WorkflowCanvas } from '../canvas/WorkflowCanvas';
import { buildGraph, stageNodeId, type WorkflowSpec } from '../graph';

/**
 * The drawing of the workflow in Run mode: the same cards and run-order
 * edges as Design, with the state, the bar and the last console lines of each
 * stage on its card. Nothing in it can be edited: there is no components
 * tray, no dragging and no link handle, and the intent shows its counts as
 * text. A stage can still be picked, which is what the detail beside the
 * drawing follows.
 */
export function RunDrawing({
  spec,
  harness,
  picked,
  onPick,
}: {
  /** The workflow with each stage's run state, from `runDrawingSpec`. */
  spec: WorkflowSpec;
  /** The harness that runs the stages, shown on each card. */
  harness: string;
  /** The name of the picked stage, when one is. */
  picked: string | undefined;
  /** Takes the name of the stage that was picked in the drawing. */
  onPick: (name: string) => void;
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
      selection={{
        selectedId: picked === undefined ? undefined : stageNodeId(picked),
        onSelect,
      }}
    />
  );
}
