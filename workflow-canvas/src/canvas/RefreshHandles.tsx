// SPDX-License-Identifier: Apache-2.0
import { useUpdateNodeInternals } from '@xyflow/react';
import { useEffect } from 'react';

/**
 * Has the canvas measure the dots of every node again whenever the set of
 * nodes changes. A stage that stops being the last one gains a run-order out
 * dot, and one that becomes the last loses it for the stop mark. React Flow
 * keeps the dots it measured when a node was first drawn, so without this the
 * arrow into a stage just added, or into the stage a reorder put last, is
 * never drawn: the dot it would start from has no place yet.
 *
 * `ids` is the ids of the nodes, in order, joined by spaces, so a change of
 * the set or of the order is a change of this prop. It draws nothing and must
 * be a child of the canvas.
 */
export function RefreshHandles({ ids }: { ids: string }) {
  const updateNodeInternals = useUpdateNodeInternals();
  useEffect(() => {
    updateNodeInternals(ids.split(' '));
  }, [ids, updateNodeInternals]);
  return null;
}
