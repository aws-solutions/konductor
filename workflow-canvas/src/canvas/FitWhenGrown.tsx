// SPDX-License-Identifier: Apache-2.0
import {
  useReactFlow,
  useStore,
  useStoreApi,
  type ReactFlowState,
} from '@xyflow/react';
import { useEffect, useRef } from 'react';
import { FIT_OPTIONS, readableViewport } from './view';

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
 * Places the graph in the view again when it gains or loses a node, when a
 * card comes out a different height, and when the pane it is drawn in changes
 * size, once every node is measured. With `fitWhole` the whole graph is
 * fitted, so the last stage of a run whose cards carry its output is never out
 * of sight. Without it a graph too tall to read whole is shown from its top,
 * as far down as the picked card, which an added stage is. It draws nothing.
 * It must be a child of the canvas.
 */
export function FitWhenGrown({
  count,
  fitWhole,
}: {
  count: number;
  fitWhole: boolean;
}) {
  const { fitView, getNodes, getNodesBounds, setViewport } = useReactFlow();
  const seen = useStore(measuredNodes);
  const store = useStoreApi();
  const fitted = useRef<string>(undefined);
  useEffect(() => {
    if (!seen.startsWith(`${count}:true:`) || fitted.current === seen) return;
    fitted.current = seen;
    const { width, height } = store.getState();
    const nodes = getNodes();
    const picked = nodes.filter((node) => node.selected);
    const readable = fitWhole
      ? undefined
      : readableViewport(
          getNodesBounds(nodes),
          width,
          height,
          picked.length > 0 ? getNodesBounds(picked) : undefined,
        );
    void (readable ? setViewport(readable) : fitView(FIT_OPTIONS));
  }, [
    seen,
    count,
    fitWhole,
    fitView,
    getNodes,
    getNodesBounds,
    setViewport,
    store,
  ]);
  return null;
}
