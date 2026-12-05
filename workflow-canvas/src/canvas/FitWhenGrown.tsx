// SPDX-License-Identifier: Apache-2.0
import { useReactFlow, useStore, type ReactFlowState } from '@xyflow/react';
import { useEffect, useRef } from 'react';
import { FIT_OPTIONS } from './view';

// How many nodes the canvas holds, whether every one has been measured, how
// tall they came out, and how much room the pane gives them. The sizes are
// rounded to whole pixels, so a sub-pixel change of layout is not a change.
function measuredNodes(state: ReactFlowState): string {
  const nodes = [...state.nodeLookup.values()];
  const measured = nodes.every((node) => node.measured.width !== undefined);
  const tall = nodes.reduce(
    (total, node) => total + Math.round(node.measured.height ?? 0),
    0,
  );
  return `${nodes.length}:${measured}:${tall}:${Math.round(state.width)}x${Math.round(state.height)}`;
}

/**
 * Fits the graph in the view again when it gains or loses a node, when a card
 * comes out a different height, and when the pane it is drawn in changes
 * size, once every node is measured. So an added stage is never out of sight,
 * and neither is the last stage of a run whose cards carry its output, in a
 * pane that grows with the window as the Run floor's does. It draws nothing.
 * It must be a child of the canvas.
 */
export function FitWhenGrown({ count }: { count: number }) {
  const { fitView } = useReactFlow();
  const seen = useStore(measuredNodes);
  const fitted = useRef<string>(undefined);
  useEffect(() => {
    if (!seen.startsWith(`${count}:true:`) || fitted.current === seen) return;
    fitted.current = seen;
    void fitView(FIT_OPTIONS);
  }, [seen, count, fitView]);
  return null;
}
