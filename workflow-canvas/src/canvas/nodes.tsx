// SPDX-License-Identifier: Apache-2.0
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import {
  DATA_IN,
  DATA_OUT,
  LOOP_IN,
  LOOP_OUT,
  NODE_HEIGHT,
  NODE_WIDTH,
  NO_OUTCOME,
  SEQUENCE_IN,
  SEQUENCE_OUT,
  stageCardHeight,
  type IntentGraphNode,
  type StageGraphNode,
  type StageRunCard,
} from '../graph';
import {
  FOCUS_GAP,
  FOCUS_WIDTH,
  NODE_RADIUS,
  nodeOutline,
  spreadStroke,
} from './card-shape';
import { StopMark } from '../canvas-parts/StopMark';
import { agentColor } from './agent-badge';
import { useContext, type DragEvent } from 'react';
import { AgentGlyph, PersonGlyph, agentKindLabel } from './agent-icon';
import { GATE_WORDS } from '../graph/build-graph';
import { STAGE_DRAG_TYPE } from './agent-drag';
import {
  DATA_IN_HINT,
  DATA_OUT_HINT,
  RUN_AFTER_HINT,
  STAGE_DRAG_HINT,
} from './port-hints';
import { ReorderContext } from './reorder-context';

type FlowNode<N extends { type: string; data: Record<string, unknown> }> = Node<
  N['data'],
  N['type']
>;

// The always-visible dot where run order enters the top edge. On a drawing
// whose order can be changed it takes a drag from another card's out dot,
// which says "run this stage right after that one".
function SequenceIn({ joinable }: { joinable: boolean }) {
  return (
    <Handle
      type="target"
      position={Position.Top}
      id={SEQUENCE_IN}
      isConnectable={joinable}
      className={runPortClass('in', joinable)}
      {...(joinable ? { title: RUN_AFTER_HINT } : {})}
    />
  );
}

// The dot on the bottom edge where run order leaves.
function SequenceOut({ joinable }: { joinable: boolean }) {
  return (
    <Handle
      type="source"
      position={Position.Bottom}
      id={SEQUENCE_OUT}
      isConnectable={joinable}
      className={runPortClass('out', joinable)}
      {...(joinable ? { title: RUN_AFTER_HINT } : {})}
    />
  );
}

// A run-order dot. Where the order can be changed it is something to take
// hold of as well as something to read, which `wf-port-join` gives it.
function runPortClass(side: 'in' | 'out', joinable: boolean): string {
  return `wf-port wf-port-${side}${joinable ? ' wf-port-join' : ''}`;
}

// The ports of a loop's back edge, near the left end of the bottom and top
// edges. Every stage has them, the last one too, which has no run-order out
// dot. They show nothing and take no connection: `on_fail` draws the edge.
function LoopPorts() {
  return (
    <>
      <Handle
        type="source"
        position={Position.Bottom}
        id={LOOP_OUT}
        isConnectable={false}
        className="wf-loop-port"
      />
      <Handle
        type="target"
        position={Position.Top}
        id={LOOP_IN}
        isConnectable={false}
        className="wf-loop-port"
      />
    </>
  );
}

// A data port, where an output link starts or ends. A drawing that cannot be
// edited still needs it: an output link is anchored to it, and an edge whose
// port is gone cannot be drawn. `quiet` leaves it in place and takes away the
// dot and the connection, so nothing offers to draw a link from it.
function portClass(side: 'in' | 'out', quiet: boolean): string {
  return `wf-data-port wf-data-port-${side}${quiet ? ' wf-data-port-quiet' : ''}`;
}

function DataIn({ quiet }: { quiet: boolean }) {
  return (
    <Handle
      type="target"
      position={Position.Left}
      id={DATA_IN}
      isConnectable={!quiet}
      className={portClass('in', quiet)}
      {...(quiet ? {} : { title: DATA_IN_HINT })}
    />
  );
}

function DataOut({ quiet }: { quiet: boolean }) {
  return (
    <Handle
      type="source"
      position={Position.Right}
      id={DATA_OUT}
      isConnectable={!quiet}
      className={portClass('out', quiet)}
      {...(quiet ? {} : { title: DATA_OUT_HINT })}
    />
  );
}

/**
 * The card behind the content of a node: one rounded outline, with the focus
 * ring and its gap drawn around it.
 */
function NodeShape({
  width,
  height,
  radius,
}: {
  width: number;
  height: number;
  radius: number;
}) {
  const outline = nodeOutline({ width, height, radius });
  return (
    <svg
      className="wf-node-shape"
      width={width}
      height={height}
      aria-hidden="true"
      focusable="false"
    >
      <path
        className="wf-focus-ring"
        strokeWidth={spreadStroke(FOCUS_GAP + FOCUS_WIDTH)}
        d={outline}
      />
      <path
        className="wf-focus-gap"
        strokeWidth={spreadStroke(FOCUS_GAP)}
        d={outline}
      />
      <path className="wf-node-body" d={outline} />
    </svg>
  );
}

const PARAM_BUTTON_STYLE = {
  root: {
    background: {
      active: 'var(--wf-intent-bg)',
      default: 'var(--wf-intent-bg)',
      hover: 'var(--wf-intent-bg)',
    },
    borderColor: {
      active: 'var(--wf-intent-text)',
      default: 'var(--wf-intent-text)',
      hover: 'var(--wf-intent-text)',
    },
    borderRadius: '999px',
    color: {
      active: 'var(--wf-intent-text)',
      default: 'var(--wf-intent-text)',
      hover: 'var(--wf-intent-text)',
    },
    focusRing: {
      borderColor: 'var(--wf-intent-text)',
      borderRadius: '999px',
    },
  },
};

// The counts of a drawing that cannot be edited. They read the same as the
// chips that open the editors, without offering a control that does nothing.
function IntentCounts({ params, checks }: { params: number; checks: number }) {
  return (
    <div className="wf-intent-counts">
      <span>checks {checks}</span>
      <span>params {params}</span>
    </div>
  );
}

/** The start of the workflow: the outcome it is for, with a run order out. */
export function IntentNode({ data }: NodeProps<FlowNode<IntentGraphNode>>) {
  const movable = useContext(ReorderContext);
  const blank = data.outcome.trim() === '';
  return (
    <div className="wf-node wf-node-intent" data-testid="node-intent">
      <NodeShape
        width={NODE_WIDTH.intent}
        height={NODE_HEIGHT.intent}
        radius={NODE_RADIUS.intent}
      />
      <div className="wf-node-title">INTENT</div>
      <div
        className="wf-node-intent-outcome"
        data-blank={blank ? 'true' : undefined}
        title={blank ? NO_OUTCOME : data.outcome}
      >
        {blank ? NO_OUTCOME : data.outcome}
      </div>
      {data.readOnly ? (
        <IntentCounts params={data.paramCount} checks={data.checkCount} />
      ) : (
        <IntentControls params={data.paramCount} checks={data.checkCount} />
      )}
      <SequenceOut joinable={movable} />
    </div>
  );
}

// The chips that open the parameter and acceptance-check editors.
function IntentControls({
  params,
  checks,
}: {
  params: number;
  checks: number;
}) {
  // One row with a gap, so the chips never touch whatever their counts are,
  // and Tab reaches them in the order they are seen.
  return (
    <div className="wf-intent-controls">
      <Box display="inline-block" data-intent-checks="true">
        <Button
          variant="normal"
          style={PARAM_BUTTON_STYLE}
          ariaLabel={`checks ${checks}, edit acceptance checks`}
          nativeButtonAttributes={{
            className: 'wf-intent-checks-control nodrag nopan nowheel nokey',
          }}
        >
          checks {checks}
        </Button>
      </Box>
      <Box display="inline-block" data-intent-params="true">
        <Button
          variant="normal"
          style={PARAM_BUTTON_STYLE}
          ariaLabel={`params ${params}, edit declared parameters`}
          nativeButtonAttributes={{
            className: 'wf-intent-params-control nodrag nopan nowheel nokey',
          }}
        >
          params {params}
        </Button>
      </Box>
    </div>
  );
}

/**
 * Where a stage of a run has got: the state word, a bar and the last of the
 * stage's console lines. The bar is decorative: the run reports how far a
 * stage has got only as its state, which the word beside it already says, so
 * a bar with no value of its own would read as an empty progress bar.
 */
function RunBlock({
  run,
  stage,
}: {
  run: StageRunCard | undefined;
  stage: string;
}) {
  return (
    <div className="wf-run-block" data-state={run?.state ?? 'none'}>
      <div className="wf-run-head">
        <span className="wf-run-state">{run?.word ?? 'No run yet'}</span>
        {/* The box below holds CARD_CONSOLE_LINES rows and no more, so the
            note that earlier lines are gone sits here instead of taking one
            of them from the newest line. */}
        {run?.dropped && run.lines.length > 0 && (
          <span className="wf-run-dropped">earlier lines not shown</span>
        )}
      </div>
      <div className="wf-run-bar" aria-hidden="true">
        <span
          className="wf-run-bar-fill"
          {...(run?.done === undefined
            ? {}
            : { style: { width: `${run.done * 100}%` } })}
        />
      </div>
      <div className="wf-run-lines" data-testid={`run-lines-${stage}`}>
        {run === undefined || run.lines.length === 0 ? (
          <div className="wf-run-line-note">
            {run?.emptyNote ?? 'Nothing has run yet'}
          </div>
        ) : (
          run.lines.map((text, index) => (
            <div className="wf-run-line" key={`${index}-${text}`} title={text}>
              {text}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

/** One stage: its name, then its agent and harness, with run order in and out. */
export function StageNode({ id, data }: NodeProps<FlowNode<StageGraphNode>>) {
  const movable = useContext(ReorderContext);
  // Only the grip starts the drag, not the whole card: a drag that began
  // anywhere on the card would take the pointer away from the data dots, and
  // a link is drawn by dragging one of those.
  const onDragStart = (event: DragEvent<HTMLSpanElement>) => {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(STAGE_DRAG_TYPE, id);
  };
  return (
    <div
      className="wf-node wf-node-stage"
      data-attention={data.attention === undefined ? undefined : 'true'}
      data-testid={`node-stage-${data.name}`}
    >
      <NodeShape
        width={NODE_WIDTH.stage}
        height={stageCardHeight(data.runBlock === true)}
        radius={NODE_RADIUS.stage}
      />
      {/* The ribbon sits over the card's top edge, so a stage the run waits
          at takes no more room than one it does not: the layout placed every
          card at one height. The step badge is in the node's accessible
          name, and so are these words. */}
      {data.attention !== undefined && (
        <span
          className="wf-attention-ribbon"
          data-testid={`attention-ribbon-${data.name}`}
          aria-hidden="true"
        >
          {data.attention}
        </span>
      )}
      <SequenceIn joinable={movable} />
      {/* A gate has no prompt to read a data link, so it takes none. */}
      <DataIn quiet={data.readOnly === true || data.gate !== undefined} />
      <DataOut quiet={data.readOnly === true} />
      {/* The step is in the node's accessible name, so the badge is a
          visual repeat of it rather than a second thing to read. */}
      <div className="wf-stage-step" aria-hidden="true">
        {data.step}
      </div>
      {movable && (
        <span
          className="wf-stage-grip nodrag nopan"
          data-testid={`stage-grip-${data.name}`}
          title={STAGE_DRAG_HINT}
          draggable
          onDragStart={onDragStart}
          aria-hidden="true"
        />
      )}
      {data.gate === undefined ? (
        <div
          className="wf-agent-badge"
          data-color={agentColor(data.agent)}
          data-kind={agentKindLabel(data.agent)}
          title={`${agentKindLabel(data.agent)}: ${data.agent}`}
          aria-hidden="true"
        >
          <AgentGlyph agent={data.agent} />
        </div>
      ) : (
        <div
          className="wf-agent-badge wf-person-badge"
          // The colours of the agent badges, which are checked for white text: a review is green and an input is blue.
          data-color={data.gate === 'human_review' ? 2 : 0}
          data-gate={data.gate}
          title={GATE_WORDS[data.gate]}
          aria-hidden="true"
        >
          <PersonGlyph />
        </div>
      )}
      <div className="wf-stage-copy">
        <div className="wf-node-title" title={data.name}>
          {data.name}
        </div>
        {data.gate === undefined ? (
          <div
            className="wf-node-sub"
            title={
              data.noAgent === true
                ? 'No agent picked'
                : `${data.agent} · ${data.harness}`
            }
          >
            {data.noAgent === true
              ? 'No agent picked'
              : `${data.agent} · ${data.harness}`}
          </div>
        ) : (
          <div
            className="wf-node-sub"
            title={`${GATE_WORDS[data.gate]} · waits for a person`}
          >
            {GATE_WORDS[data.gate]} · waits for a person
          </div>
        )}
        {data.description && (
          <div className="wf-node-description" title={data.descriptionTitle}>
            {data.description}
          </div>
        )}
        {data.problem && (
          <div
            className="wf-stage-problem"
            title={data.problem}
            role="button"
            tabIndex={0}
            data-stage-problems="true"
            aria-label={`Show ${data.problemCount ?? 1} ${data.problemCount === 1 ? 'finding' : 'findings'} for stage ${data.name}`}
          >
            {data.problem}
          </div>
        )}
        {data.runBlock && <RunBlock run={data.run} stage={data.name} />}
      </div>
      <LoopPorts />
      {data.endsRun ? (
        <span className="wf-node-stop">
          <StopMark stage={data.name} state={data.stopState} />
        </span>
      ) : (
        <SequenceOut joinable={movable} />
      )}
    </div>
  );
}
