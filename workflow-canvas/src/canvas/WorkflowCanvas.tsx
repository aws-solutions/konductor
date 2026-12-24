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
import {
  DATA_IN,
  DATA_OUT,
  INTENT_ID,
  SEQUENCE_IN,
  SEQUENCE_OUT,
  type CanvasGraph,
  type GraphEdge,
} from '../graph';
import './canvas.css';
import { AGENT_DRAG_TYPE, STAGE_DRAG_TYPE } from './agent-drag';
import {
  DETAIL_ARIA_LABELS,
  READ_ONLY_ARIA_LABELS,
  SELECTABLE_ARIA_LABELS,
} from './aria-labels';
import { BackLoopEdge } from './BackLoopEdge';
import { DataLoopEdge } from './DataLoopEdge';
import { FitWhenGrown } from './FitWhenGrown';
import { RefreshHandles } from './RefreshHandles';
import { FloorBar, type FloorProps } from './FloorBar';
import { IntentNode, StageNode } from './nodes';
import { ReorderContext } from './reorder-context';
import { markSelectable } from './selection';
import {
  CANVAS_MIN_HEIGHT,
  FIT_OPTIONS,
  MINIMAP_SIZE,
  MIN_ZOOM,
  RECONNECT_RADIUS,
} from './view';

const NODE_TYPES: NodeTypes = {
  intent: IntentNode,
  stage: StageNode,
};

// The cards a click or Enter picks: a stage, or the intent.
const PICKABLE = '.react-flow__node-stage, .react-flow__node-intent';

const EDGE_TYPES: EdgeTypes = {
  'data-loop': DataLoopEdge,
  'back-loop': BackLoopEdge,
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

/**
 * How a stage was chosen. A choice with the pointer leaves the focus where
 * the person put it, on the card; a choice with a key moves it on to what
 * the choice opens, which is where the keyboard was heading.
 */
export type SelectedBy = 'pointer' | 'key';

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
   * Enter or Space, also when it is the selected one already, and with how
   * the choice was made.
   */
  onSelect(nodeId: string, by: SelectedBy): void;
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

/** Deletes the stage a person asks to delete in the drawing. */
export interface CanvasDeletion {
  /**
   * Called with the id of the stage node that Delete or Backspace was pressed
   * on. The caller holds the one rule for whether a stage can go and says why
   * when it cannot, so the drawing asks and does not decide.
   */
  onDelete(nodeId: string): void;
}

/** Which arrow an ask was made at: the nodes it runs between. */
export interface ArrowKey {
  readonly source: string;
  readonly target: string;
}

/**
 * Moves a stage to another place in the run order, by dragging a card or by
 * working the arrows between the cards. An arrow is the order of the stages
 * drawn, so every ask here is a move of one stage in that list.
 */
export interface CanvasReorder {
  /** Why no stage can be moved now. Without it, they can. */
  disabledReason?: string;
  /**
   * What the last ask about an arrow said, and the arrow it was asked at. It
   * is shown only while that arrow is the picked one, so a reason never ends
   * up beside an arrow it is not about.
   */
  note?: ArrowKey & { readonly text: string };
  /**
   * Called with the id of the node that was dragged and the place it was
   * dropped at, counting the cards as they stand. The caller works out the
   * place in the list and may refuse the move with a reason of its own.
   */
  onMove(nodeId: string, index: number): void;
  /**
   * Called to run the stage of `nodeId` right after the node the arrow comes
   * from, which is a stage card or the intent. It answers a drag between two
   * run-order dots, an arrow whose end was dragged onto another card, and
   * the "Move after" item of an arrow's menu. `at` is the arrow the ask was
   * made at, for an ask made at one; a drag is made at no arrow, and its
   * refusal belongs above the drawing with the other refused moves.
   */
  onAfter(afterNodeId: string, nodeId: string, at?: ArrowKey): void;
  /** Called to run the stage of `nodeId` last, which cuts it out of its place. */
  onToEnd(nodeId: string, at: ArrowKey): void;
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

/**
 * Moves the focus on once the card whose stage was asked to go has gone: to
 * the card that took its place, or to the one before it, or to the drawing
 * itself when the card deleted was the only one left in it.
 *
 * The drawing loses the card a render after the ask, so this waits for it,
 * and an ask that was refused leaves the card where it is and the focus with
 * it. Three frames are plenty for the render and bound the wait.
 */
function focusWhenGone(
  root: HTMLElement,
  nodeId: string,
  place: number,
  tries = 3,
): void {
  const stages = stageElements(root);
  if (stages.some((stage) => stage.dataset.id === nodeId)) {
    if (tries > 0) {
      requestAnimationFrame(() =>
        focusWhenGone(root, nodeId, place, tries - 1),
      );
    }
    return;
  }
  (stages[place] ?? stages[place - 1] ?? root).focus();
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
 * by a click, Enter or Space; without it the canvas is read-only. With
 * `deletion`, Delete or Backspace on a card asks for that stage to go. Each
 * node can be reached with the Tab key, which also brings it into view.
 */
export function WorkflowCanvas({
  graph,
  selection,
  insertion,
  linking,
  deletion,
  reorder,
  floor,
  fitWhole = false,
}: {
  graph: CanvasGraph;
  selection?: CanvasSelection;
  insertion?: CanvasInsertion;
  linking?: CanvasLinking;
  /** Deletes a stage from the drawing. Without it, no key deletes one. */
  deletion?: CanvasDeletion;
  /** Moves a stage in the run order. Without it, no card can be dragged. */
  reorder?: CanvasReorder;
  /** The bar above the drawing. Without it the drawing has none. */
  floor?: FloorProps;
  /**
   * The view always fits the whole graph, however small that draws the
   * cards. The Run view asks for this, so the last stage of a run is in
   * sight. Without it a tall graph opens readable from its top.
   */
  fitWhole?: boolean;
}) {
  const selectedId = selection?.selectedId;
  const onSelect = selection?.onSelect;
  const onProblems = selection?.onProblems;
  const onParams = selection?.onParams;
  const onChecks = selection?.onChecks;
  const root = useRef<HTMLDivElement>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string>();
  // A run-order arrow can be picked, and so acted on, only where the order
  // can be changed. Elsewhere there is nothing an arrow could do.
  const orderEdits = reorder !== undefined;
  const orderReason = reorder?.disabledReason;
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
  // Deletes the stage of the card the key was pressed on, and moves the focus
  // on once that card has gone. The card may stay: a recipe keeps its last
  // stage, and a frozen recipe or one with a save in flight takes no change.
  const deleteStage = useCallback(
    (card: HTMLElement) => {
      const nodeId = card.dataset.id;
      if (nodeId === undefined || !deletion) return;
      const held = root.current ?? document.body;
      const place = stageElements(held).indexOf(card);
      deletion.onDelete(nodeId);
      requestAnimationFrame(() => focusWhenGone(held, nodeId, place));
    },
    [deletion],
  );
  const selectedOrder = orderEdits
    ? graph.edges.find(
        (edge) => edge.id === selectedEdgeId && edge.output === undefined,
      )
    : undefined;
  // The stage the selected arrow points at: the one every ask about that
  // arrow moves, since an arrow says which stage runs next.
  const movedByArrow = graph.nodes.find(
    (node) => node.id === selectedOrder?.target && node.type === 'stage',
  );
  const movedName =
    movedByArrow?.type === 'stage' ? movedByArrow.data.name : undefined;
  // The reason shown beside the arrow: the last ask's, and only while the
  // arrow it was asked at is still the picked one.
  const note = reorder?.note;
  const arrowNote =
    note !== undefined &&
    selectedOrder !== undefined &&
    note.source === selectedOrder.source &&
    note.target === selectedOrder.target
      ? note.text
      : undefined;
  // What the menu of the selected arrow offers: every other stage to run it
  // after, and the end of the run. The stage it already follows is left out,
  // because picking it would ask for the order it is in.
  const afterItems = useMemo(
    () =>
      selectedOrder === undefined
        ? []
        : graph.nodes.flatMap((node) =>
            node.type === 'stage' &&
            node.id !== selectedOrder.target &&
            node.id !== selectedOrder.source
              ? [{ id: `after:${node.id}`, text: node.data.name }]
              : [],
          ),
    [graph.nodes, selectedOrder],
  );
  const edges = useMemo(
    () =>
      graph.edges.map((edge) =>
        // A back edge is drawn from `on_fail`, which Properties edits, so it
        // moves nothing and picks nothing.
        edge.type === 'back-loop'
          ? {
              ...edge,
              ...DATA_LABEL_PILL,
              className: 'wf-back-edge',
              focusable: false,
              selectable: false,
              reconnectable: false,
            }
          : edge.output && links
            ? {
                ...edge,
                ...DATA_LABEL_PILL,
                className: 'wf-data-edge',
                focusable: true,
                selectable: true,
                // A data link is drawn from the prompt that names the output,
                // not from the stage list, so neither of its ends moves a
                // stage. Saying so here is what keeps the handles off it: a
                // canvas-wide default would put them on every edge.
                reconnectable: false,
                selected: edge.id === selectedEdgeId,
              }
            : {
                ...edge,
                ...(edge.output
                  ? { ...DATA_LABEL_PILL, className: 'wf-data-edge' }
                  : {}),
                focusable: edge.output === undefined && orderEdits,
                selectable: edge.output === undefined && orderEdits,
                reconnectable: edge.output === undefined && orderEdits,
                selected: edge.id === selectedEdgeId,
              },
      ),
    [graph.edges, links, orderEdits, selectedEdgeId],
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
        return;
      }
      // Choosing a card asks for its keys every time, not only when the
      // choice changes: React Flow reports no selection change for the card
      // that is picked already, and that card's Delete and Move controls are
      // in Properties, which the ask is what opens.
      const card = target.closest<HTMLElement>(PICKABLE);
      if (onSelect && card) onSelect(card.dataset.id ?? '', 'pointer');
    },
    [onChecks, onParams, onProblems, onSelect],
  );
  // The nodes carry React Flow's `nokey` class (see markSelectable), so it
  // leaves their keys alone: Escape no longer drops focus, and a key is not
  // stopped on its way to the page. Enter or Space on a stage or the intent
  // chooses it here, also when it is the selected one already.
  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const asksDelete = event.key === 'Delete' || event.key === 'Backspace';
      // The key acts on the card it was pressed on, which is the card the
      // person is looking at. Nothing on a card is typed into, so no keys of
      // a text box are taken here.
      const card =
        event.target instanceof HTMLElement &&
        event.target.classList.contains('react-flow__node-stage')
          ? event.target
          : undefined;
      if (asksDelete && card && deletion) {
        event.preventDefault();
        deleteStage(card);
        return;
      }
      // An edge's keys belong to the edge the key was pressed on, as a card's
      // do, and only while that edge is the picked one. A press that landed
      // on another arrow, on Arrow actions or on the bar below would
      // otherwise move a stage the person was not looking at.
      const onPickedEdge =
        event.target instanceof Element &&
        event.target.closest('.react-flow__edge')?.getAttribute('data-id') ===
          selectedEdgeId;
      if (selectedLink && asksDelete && onPickedEdge) {
        event.preventDefault();
        removeLink(selectedLink);
        return;
      }
      if (selectedOrder && asksDelete && onPickedEdge) {
        event.preventDefault();
        // A refused ask goes through too: the view holds the reason, and a
        // key press has nothing else to read it from.
        reorder?.onToEnd(selectedOrder.target, {
          source: selectedOrder.source,
          target: selectedOrder.target,
        });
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
      if (!node.matches(PICKABLE)) return;
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      onSelect(node.dataset.id ?? '', 'key');
    },
    [
      deleteStage,
      deletion,
      onProblems,
      onSelect,
      removeLink,
      reorder,
      selectedEdgeId,
      selectedLink,
      selectedOrder,
    ],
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
        // React Flow reports a selection change for a click; Enter and Space
        // are this canvas's own, and are answered above. A click on the
        // intent is answered by `onClick` alone, which knows whether it
        // landed on the card or on its checks or params control.
        if (
          change.type === 'select' &&
          change.selected &&
          change.id !== INTENT_ID
        ) {
          onSelect?.(change.id, 'pointer');
        }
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
      const { source, target, sourceHandle, targetHandle } = connection;
      if (!source || !target) return;
      if (
        sourceHandle === DATA_OUT &&
        targetHandle === DATA_IN &&
        linking?.disabledReason === undefined
      ) {
        linking?.onLink?.(source, target);
        return;
      }
      // Joining two run-order dots says "run that stage right after this
      // one", which moves a stage in the list. A run-order dot draws no data
      // link, whichever dot the drag started from.
      if (
        sourceHandle === SEQUENCE_OUT &&
        targetHandle === SEQUENCE_IN &&
        orderReason === undefined
      ) {
        reorder?.onAfter(source, target);
      }
    },
    [linking, orderReason, reorder],
  );
  // Dragging either end of an arrow onto another card says the same thing as
  // drawing it: the stage the arrow points at runs right after the one it
  // comes from.
  const onReconnect = useCallback(
    (old: Edge, connection: Connection) => {
      const { source, target, sourceHandle, targetHandle } = connection;
      if (!source || !target) return;
      // Only a run-order arrow moves a stage. A data edge is left alone
      // whatever it was dragged onto, so dragging one can never reorder.
      const dragged = graph.edges.find((edge) => edge.id === old.id);
      if (dragged === undefined || dragged.output !== undefined) return;
      if (sourceHandle !== SEQUENCE_OUT || targetHandle !== SEQUENCE_IN) return;
      if (orderReason !== undefined) return;
      reorder?.onAfter(source, target);
    },
    [graph.edges, orderReason, reorder],
  );
  // Whether this canvas does anything with the edge that was clicked: a data
  // link where it links, a run-order arrow where it reorders.
  const picks = useCallback(
    (edge: Edge) =>
      graph.edges.some(
        (one) =>
          one.id === edge.id &&
          one.type !== 'back-loop' &&
          (one.output === undefined ? orderEdits : links),
      ),
    [graph.edges, links, orderEdits],
  );
  const onEdgeClick = useCallback(
    (_event: MouseEvent, edge: Edge) => {
      if (picks(edge)) setSelectedEdgeId(edge.id);
    },
    [picks],
  );
  const onEdgeContextMenu = useCallback(
    (event: MouseEvent, edge: Edge) => {
      if (!picks(edge)) return;
      event.preventDefault();
      setSelectedEdgeId(edge.id);
    },
    [picks],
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
          /* The focus lands here when the last card of the drawing goes, so
             it stays inside the drawing rather than falling to the page. It
             is no tab stop: -1 keeps it out of the tab order. */
          tabIndex={-1}
          onClick={onClick}
          onKeyDown={onKeyDown}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
          title={insertion?.disabledReason}
        >
          {floor && <FloorBar {...floor} />}
          {/* The pane is never shorter than the zoom floor is derived for,
            whatever the bar above it leaves. The Run floor sets its own
            smallest height. */}
          <div
            className="wf-canvas-flow"
            {...(fitWhole ? {} : { style: { minHeight: CANVAS_MIN_HEIGHT } })}
          >
            {selectedOrder && movedName !== undefined && (
              <>
                <div className="wf-link-menu">
                  <ButtonDropdown
                    items={[
                      {
                        id: 'end',
                        text: `Move ${movedName} to the end`,
                      },
                      {
                        id: 'after',
                        text: `Move ${movedName} after...`,
                        items: afterItems,
                        disabled: afterItems.length === 0,
                      },
                    ]}
                    disabled={orderReason !== undefined}
                    {...(orderReason === undefined
                      ? {}
                      : { disabledReason: orderReason })}
                    onItemClick={({ detail }) => {
                      const at = {
                        source: selectedOrder.source,
                        target: selectedOrder.target,
                      };
                      if (detail.id === 'end') {
                        reorder?.onToEnd(selectedOrder.target, at);
                        return;
                      }
                      const after = detail.id.startsWith('after:')
                        ? detail.id.slice('after:'.length)
                        : undefined;
                      if (after) {
                        reorder?.onAfter(after, selectedOrder.target, at);
                      }
                    }}
                  >
                    Arrow actions
                  </ButtonDropdown>
                </div>
                {arrowNote !== undefined && (
                  <p className="wf-order-note" data-testid="arrow-note">
                    {arrowNote}
                  </p>
                )}
              </>
            )}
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
                (linking?.onLink !== undefined &&
                  linking.disabledReason === undefined) ||
                (orderEdits && orderReason === undefined)
              }
              elementsSelectable={onSelect !== undefined}
              // React Flow's own delete key listens on the whole page and
              // takes every picked link wherever the key was pressed, so
              // onKeyDown is the one path for Delete and Backspace.
              deleteKeyCode={null}
              edgesFocusable={links || orderEdits}
              edgesReconnectable={false}
              reconnectRadius={RECONNECT_RADIUS}
              onConnect={onConnect}
              onReconnect={onReconnect}
              onEdgesChange={onEdgesChange}
              onEdgeClick={onEdgeClick}
              onEdgeContextMenu={onEdgeContextMenu}
              onNodesChange={onNodesChange}
              ariaLabelConfig={ariaLabels}
              zoomOnScroll={false}
              preventScrolling={false}
              minZoom={MIN_ZOOM}
              fitView={fitWhole}
              fitViewOptions={FIT_OPTIONS}
            >
              <FitWhenGrown count={graph.nodes.length} fitWhole={fitWhole} />
              <RefreshHandles
                ids={graph.nodes.map((node) => node.id).join(' ')}
              />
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
