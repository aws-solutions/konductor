// SPDX-License-Identifier: Apache-2.0
import ButtonDropdown from '@cloudscape-design/components/button-dropdown';
import {
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  type Connection,
  type DefaultEdgeOptions,
  type Edge,
  type EdgeChange,
  type EdgeTypes,
  type NodeChange,
  type NodeTypes,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import { DATA_IN, DATA_OUT, type CanvasGraph, type GraphEdge } from '../graph';
import './canvas.css';
import { AGENT_DRAG_TYPE, STAGE_DRAG_TYPE } from './agent-drag';
import {
  DETAIL_ARIA_LABELS,
  READ_ONLY_ARIA_LABELS,
  SELECTABLE_ARIA_LABELS,
} from './aria-labels';
import { DataLoopEdge } from './DataLoopEdge';
import { FitWhenGrown } from './FitWhenGrown';
import { FloorBar, type FloorProps } from './FloorBar';
import { IntentNode, StageNode } from './nodes';
import { ReorderContext } from './reorder-context';
import { markSelectable } from './selection';
import { CANVAS_HEIGHT, FIT_OPTIONS, MINIMAP_SIZE, MIN_ZOOM } from './view';

const NODE_TYPES: NodeTypes = {
  intent: IntentNode,
  stage: StageNode,
};

const EDGE_TYPES: EdgeTypes = {
  'data-loop': DataLoopEdge,
};

const EDGE_OPTIONS: DefaultEdgeOptions = {
  type: 'straight',
  markerEnd: {
    type: MarkerType.ArrowClosed,
    color: 'var(--wf-edge)',
    width: 16,
    height: 16,
  },
};

/**
 * What makes an output name on a link read as a pill: a rounded plate behind
 * it, which `canvas.css` fills and outlines.
 */
const DATA_LABEL_PILL = {
  labelShowBg: true,
  labelBgPadding: [7, 2] as [number, number],
  labelBgBorderRadius: 999,
};

/** What choosing a stage leads to, which the keyboard instructions say. */
export type SelectionOpens = 'properties' | 'detail';

/** Which stage is selected and what to do when another one is chosen. */
export interface CanvasSelection {
  /** The id of the selected node. */
  selectedId: string | undefined;
  /**
   * What choosing a stage opens: the keys of the stage to edit, or, on a
   * drawing that cannot be edited, what the stage is doing. It defaults to
   * `properties`, as the Design view's does.
   */
  opens?: SelectionOpens;
  /**
   * Called with the id of the stage node that was clicked, or chosen with
   * Enter or Space, also when it is the selected one already.
   */
  onSelect(nodeId: string): void;
  /** Moves focus from a stage problem summary to the full findings. */
  onProblems?(nodeId: string): void;
  /** Opens the workflow parameter editor from the intent card. */
  onParams?(): void;
  /** Opens the intent acceptance-check editor. */
  onChecks?(): void;
}

/** Creates and removes data links between stages. */
export interface CanvasLinking {
  disabledReason?: string;
  deleteBlocker?(
    sourceNodeId: string,
    targetNodeId: string,
    output: string,
    generated: boolean,
  ): string | undefined;
  onLink?(sourceNodeId: string, targetNodeId: string): void;
  onDelete(
    sourceNodeId: string,
    targetNodeId: string,
    output: string,
    generated: boolean,
  ): void;
}

export interface CanvasInsertion {
  disabledReason?: string;
  onInsert(index: number, agent: string): void;
}

/** Moves a stage to another place in the run order. */
export interface CanvasReorder {
  /** Why no stage can be moved now. Without it, they can. */
  disabledReason?: string;
  /**
   * Called with the id of the node that was dragged and the place it was
   * dropped at, counting the cards as they stand. The caller works out the
   * place in the list and may refuse the move with a reason of its own.
   */
  onMove(nodeId: string, index: number): void;
}

function stageElements(root: HTMLElement): HTMLElement[] {
  return [
    ...root.querySelectorAll<HTMLElement>('.react-flow__node-stage'),
  ].sort(
    (left, right) =>
      left.getBoundingClientRect().top - right.getBoundingClientRect().top,
  );
}

function dropIndex(root: HTMLElement, y: number): number {
  const stages = stageElements(root);
  const found = stages.findIndex((stage) => {
    const bounds = stage.getBoundingClientRect();
    return y < bounds.top + bounds.height / 2;
  });
  return found < 0 ? stages.length : found;
}

function markDrop(root: HTMLElement, index?: number): void {
  const stages = stageElements(root);
  for (const stage of stages) {
    stage.classList.remove('wf-drop-before', 'wf-drop-after');
  }
  if (index === undefined || stages.length === 0) return;
  const target = stages[index];
  if (target) target.classList.add('wf-drop-before');
  else stages.at(-1)?.classList.add('wf-drop-after');
}

/**
 * Draws the graph of a recipe. The view can be panned and zoomed. The canvas
 * moves no node itself; with `reorder`, a card is dragged by its grip to
 * change the order of the stages. With `linking`, stage data ports can be connected and
 * selected data edges can be deleted. With `selection`, a stage can be chosen
 * by a click, Enter or Space; without it the canvas is read-only. Each node
 * can be reached with the Tab key, which also brings it into view.
 */
export function WorkflowCanvas({
  graph,
  selection,
  insertion,
  linking,
  reorder,
  floor,
  fill = false,
}: {
  graph: CanvasGraph;
  selection?: CanvasSelection;
  insertion?: CanvasInsertion;
  linking?: CanvasLinking;
  /** Moves a stage in the run order. Without it, no card can be dragged. */
  reorder?: CanvasReorder;
  /** The bar above the drawing. Without it the drawing has none. */
  floor?: FloorProps;
  /**
   * The drawing fills the height its container gives it, instead of taking
   * `CANVAS_HEIGHT`. The Run view asks for this: the floor there is as tall
   * as the window, so a drawing of a fixed height would leave the cards of a
   * run in a short band with the page empty under them.
   */
  fill?: boolean;
}) {
  const selectedId = selection?.selectedId;
  const onSelect = selection?.onSelect;
  const onProblems = selection?.onProblems;
  const onParams = selection?.onParams;
  const onChecks = selection?.onChecks;
  const root = useRef<HTMLDivElement>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string>();
  // A data edge can be picked, and so acted on, only on a canvas that links.
  // A drawing without `linking` has nothing to do with one, so it must not
  // offer the edge menu or a Delete link action that could only do nothing.
  const links = linking !== undefined;
  const selectedLink = links
    ? graph.edges.find(
        (edge) => edge.id === selectedEdgeId && edge.output !== undefined,
      )
    : undefined;
  const deleteReason = useCallback(
    (edge: GraphEdge | undefined) =>
      edge?.output
        ? (linking?.disabledReason ??
          linking?.deleteBlocker?.(
            edge.source,
            edge.target,
            edge.output,
            edge.generated === true,
          ))
        : undefined,
    [linking],
  );
  const removeLink = useCallback(
    (edge: GraphEdge | undefined) => {
      if (!edge?.output || deleteReason(edge)) return;
      linking?.onDelete(
        edge.source,
        edge.target,
        edge.output,
        edge.generated === true,
      );
      setSelectedEdgeId(undefined);
      if (edge.generated) {
        requestAnimationFrame(() => {
          stageElements(root.current ?? document.body)
            .find((stage) => stage.dataset.id === edge.target)
            ?.focus();
        });
      }
    },
    [deleteReason, linking],
  );
  const edges = useMemo(
    () =>
      graph.edges.map((edge) =>
        edge.output && links
          ? {
              ...edge,
              ...DATA_LABEL_PILL,
              className: 'wf-data-edge',
              deletable: deleteReason(edge) === undefined,
              focusable: true,
              selectable: true,
              selected: edge.id === selectedEdgeId,
            }
          : {
              ...edge,
              ...(edge.output
                ? { ...DATA_LABEL_PILL, className: 'wf-data-edge' }
                : {}),
              deletable: false,
              focusable: false,
              selectable: false,
            },
      ),
    [deleteReason, graph.edges, links, selectedEdgeId],
  );
  const nodes = useMemo(
    () => (onSelect ? markSelectable(graph.nodes, selectedId) : graph.nodes),
    [graph.nodes, onSelect, selectedId],
  );
  const onClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const problem = target.closest<HTMLElement>(
        '[data-stage-problems="true"]',
      );
      if (onProblems && problem) {
        const node = problem.closest<HTMLElement>('.react-flow__node-stage');
        onProblems(node?.dataset.id ?? '');
        return;
      }
      if (onChecks && target.closest('[data-intent-checks="true"]')) {
        onChecks();
        return;
      }
      if (onParams && target.closest('[data-intent-params="true"]')) {
        onParams();
      }
    },
    [onChecks, onParams, onProblems],
  );
  // The nodes carry React Flow's `nokey` class (see markSelectable), so it
  // leaves their keys alone: Escape no longer drops focus, and a key is not
  // stopped on its way to the page. Enter or Space on a stage chooses it here,
  // also when it is the selected one already.
  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (
        selectedLink &&
        (event.key === 'Delete' || event.key === 'Backspace')
      ) {
        event.preventDefault();
        removeLink(selectedLink);
        return;
      }
      const node = event.target;
      if (!(node instanceof HTMLElement)) return;
      if (
        onProblems &&
        node.closest('[data-stage-problems="true"]') &&
        (event.key === 'Enter' || event.key === ' ')
      ) {
        event.preventDefault();
        const stage = node.closest<HTMLElement>('.react-flow__node-stage');
        onProblems(stage?.dataset.id ?? '');
        return;
      }
      if (!onSelect) return;
      if (!node.classList.contains('react-flow__node-stage')) return;
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      onSelect(node.dataset.id ?? '');
    },
    [onProblems, onSelect, removeLink, selectedLink],
  );
  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    setSelectedEdgeId((current) => {
      let next = current;
      for (const change of changes) {
        if (change.type !== 'select') continue;
        if (change.selected) next = change.id;
        else if (next === change.id) next = undefined;
      }
      return next;
    });
  }, []);
  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      for (const change of changes) {
        if (change.type === 'select' && change.selected) onSelect?.(change.id);
      }
    },
    [onSelect],
  );
  // What a drag over the drawing would do: add a stage from the tray, or move
  // the one being dragged. Either way the place it would land is marked.
  const carried = useCallback(
    (types: readonly string[]) => {
      if (
        insertion &&
        !insertion.disabledReason &&
        types.includes(AGENT_DRAG_TYPE)
      ) {
        return 'copy' as const;
      }
      if (reorder && !reorder.disabledReason && types.includes(STAGE_DRAG_TYPE))
        return 'move' as const;
      return undefined;
    },
    [insertion, reorder],
  );
  const onDragOver = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      const effect = carried(event.dataTransfer.types);
      if (!effect) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = effect;
      markDrop(
        event.currentTarget,
        dropIndex(event.currentTarget, event.clientY),
      );
    },
    [carried],
  );
  const onDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    const next = event.relatedTarget;
    if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
      markDrop(event.currentTarget);
    }
  }, []);
  const onDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      const effect = carried(event.dataTransfer.types);
      if (!effect) return;
      event.preventDefault();
      const index = dropIndex(event.currentTarget, event.clientY);
      markDrop(event.currentTarget);
      if (effect === 'copy') {
        const agent = event.dataTransfer.getData(AGENT_DRAG_TYPE);
        if (agent) insertion?.onInsert(index, agent);
        return;
      }
      const node = event.dataTransfer.getData(STAGE_DRAG_TYPE);
      if (node) reorder?.onMove(node, index);
    },
    [carried, insertion, reorder],
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      if (
        connection.source &&
        connection.target &&
        connection.sourceHandle === DATA_OUT &&
        connection.targetHandle === DATA_IN &&
        linking?.disabledReason === undefined
      ) {
        linking?.onLink?.(connection.source, connection.target);
      }
    },
    [linking],
  );
  const onEdgesDelete = useCallback(
    (deleted: Edge[]) => {
      for (const edge of deleted) {
        removeLink(graph.edges.find((candidate) => candidate.id === edge.id));
      }
    },
    [graph.edges, removeLink],
  );
  const onEdgeClick = useCallback(
    (_event: MouseEvent, edge: Edge) => {
      if (links) setSelectedEdgeId(edge.id);
    },
    [links],
  );
  const onEdgeContextMenu = useCallback(
    (event: MouseEvent, edge: Edge) => {
      if (!links) return;
      event.preventDefault();
      setSelectedEdgeId(edge.id);
    },
    [links],
  );

  const selectedDeleteReason = deleteReason(selectedLink);
  const ariaLabels = !onSelect
    ? READ_ONLY_ARIA_LABELS
    : selection?.opens === 'detail'
      ? DETAIL_ARIA_LABELS
      : SELECTABLE_ARIA_LABELS;

  return (
    <ReactFlowProvider>
      <ReorderContext.Provider
        value={reorder !== undefined && reorder.disabledReason === undefined}
      >
        <div
          ref={root}
          className="wf-canvas"
          role="region"
          aria-label="Recipe graph"
          onClick={onClick}
          onKeyDown={onKeyDown}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
          title={insertion?.disabledReason}
        >
          {floor && <FloorBar {...floor} />}
          {/* The drawing keeps its full height whether there is a bar above it
            or not, so the fit and the zoom floor do not depend on the bar. */}
          <div
            className={`wf-canvas-flow${fill ? ' wf-canvas-flow-fill' : ''}`}
            {...(fill ? {} : { style: { height: CANVAS_HEIGHT } })}
          >
            {selectedLink && (
              <div className="wf-link-menu">
                <ButtonDropdown
                  items={[{ id: 'delete', text: 'Delete link' }]}
                  disabled={selectedDeleteReason !== undefined}
                  disabledReason={selectedDeleteReason}
                  onItemClick={({ detail }) => {
                    if (detail.id === 'delete') removeLink(selectedLink);
                  }}
                >
                  Link actions
                </ButtonDropdown>
              </div>
            )}
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={NODE_TYPES}
              edgeTypes={EDGE_TYPES}
              defaultEdgeOptions={EDGE_OPTIONS}
              nodesDraggable={false}
              nodesConnectable={
                linking?.onLink !== undefined &&
                linking.disabledReason === undefined
              }
              elementsSelectable={onSelect !== undefined}
              edgesFocusable={linking !== undefined}
              edgesReconnectable={false}
              onConnect={onConnect}
              onEdgesChange={onEdgesChange}
              onEdgesDelete={onEdgesDelete}
              onEdgeClick={onEdgeClick}
              onEdgeContextMenu={onEdgeContextMenu}
              onNodesChange={onNodesChange}
              ariaLabelConfig={ariaLabels}
              zoomOnScroll={false}
              preventScrolling={false}
              minZoom={MIN_ZOOM}
              fitView
              fitViewOptions={FIT_OPTIONS}
            >
              <FitWhenGrown count={graph.nodes.length} />
              <Background
                variant={BackgroundVariant.Dots}
                color="var(--wf-canvas-dots)"
              />
              {/* No fit button here: the floor bar's Fit is the one fit
                  control. React Flow's own button takes this component's
                  `fitViewOptions`, which would leave out the map's gutter
                  and put the last card's right port back under the map. */}
              <Controls showInteractive={false} showFitView={false} />
              {/* The map shows where the view sits and is not operated: React
                  Flow draws it as an image no key can reach, so panning and
                  zooming it would be for pointers only. The zoom controls and
                  Fit stay the one path to the view. */}
              <MiniMap
                style={MINIMAP_SIZE}
                ariaLabel="Map of the whole drawing"
                nodeColor="var(--wf-minimap-node)"
                nodeStrokeWidth={0}
                maskColor="transparent"
                maskStrokeColor="var(--wf-focus)"
                maskStrokeWidth={3}
              />
            </ReactFlow>
          </div>
        </div>
      </ReorderContext.Provider>
    </ReactFlowProvider>
  );
}
