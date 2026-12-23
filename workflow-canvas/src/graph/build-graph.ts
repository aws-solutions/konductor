// SPDX-License-Identifier: Apache-2.0
import { NODE_HEIGHT, NODE_WIDTH, stackDown, stageCardHeight } from './layout';
import { withStopMarks } from './stop-marks';
import {
  DATA_IN,
  DATA_OUT,
  LOOP_IN,
  LOOP_OUT,
  SEQUENCE_IN,
  SEQUENCE_OUT,
  type CanvasGraph,
  type GateKind,
  type GraphEdge,
  type GraphNode,
  type IntentGraphNode,
  type StageGraphNode,
  type StageSpec,
  type Unplaced,
  type UnplacedNode,
  type WorkflowSpec,
} from './model';

/** What the intent card says while the recipe states no outcome. */
export const NO_OUTCOME = 'No outcome yet';

/** The id of the node that draws the intent. */
export const INTENT_ID = 'intent';

/**
 * The id of the node that draws a stage, from its `id`, or from its name if
 * it has no id.
 */
export function stageNodeId(key: string): string {
  return `stage-${key}`;
}

function intentNode(spec: WorkflowSpec): Unplaced<IntentGraphNode> {
  return {
    id: INTENT_ID,
    ariaLabel: `Intent: ${spec.intent.outcome.trim() || NO_OUTCOME}`,
    type: 'intent',
    width: NODE_WIDTH.intent,
    height: NODE_HEIGHT.intent,
    data: {
      outcome: spec.intent.outcome,
      paramCount: spec.paramCount ?? 0,
      checkCount: spec.checkCount ?? 0,
      ...(spec.readOnly === true ? { readOnly: true as const } : {}),
    },
  };
}

function problemOf(
  stage: StageSpec,
): Pick<StageGraphNode['data'], 'problem' | 'problemCount'> {
  const messages = [...new Set(stage.problems ?? [])];
  const first = messages[0];
  if (!first) return {};
  const more = messages.length - 1;
  return {
    problem: more > 0 ? `${first} ${more} more.` : first,
    problemCount: messages.length,
  };
}

/** What the card and the screen reader call each kind of gate. */
export const GATE_WORDS = {
  human_review: 'Human review',
  human_input: 'Human input',
} as const;

/** The kind of a stage that waits for a person, or `undefined` for any other. */
function noAgent(stage: StageSpec): boolean {
  return (stage.kind ?? 'agent') === 'agent' && stage.agent === '';
}

function gateOf(stage: StageSpec): GateKind | undefined {
  return stage.kind === 'human_review' || stage.kind === 'human_input'
    ? stage.kind
    : undefined;
}

// Every stage says where it comes in run order, which is the number its card
// carries. Two stages may share a name, and the step tells those apart too.
function stageLabel(
  stage: StageSpec,
  harness: string,
  place: { step: number; steps: number },
): string {
  const summary = problemOf(stage).problem;
  const problem = summary ? `, problem: ${summary}` : '';
  const run = stage.run ? `, ${stage.run.word.toLowerCase()}` : '';
  // A stage the run is waiting at says so in its name, so a screen reader
  // hears it from the card itself and not only from the notice.
  const waiting = stage.attention ? `, ${stage.attention}` : '';
  const gate = gateOf(stage);
  const who =
    gate === undefined
      ? noAgent(stage)
        ? 'no agent picked'
        : `agent ${stage.agent}, harness ${harness}`
      : `${GATE_WORDS[gate].toLowerCase()}, waits for a person`;
  return (
    `Stage ${stage.name}, step ${place.step} of ${place.steps}, ` +
    `${who}${run}${waiting}${problem}`
  );
}

function descriptionOf(
  stage: StageSpec,
): Pick<StageGraphNode['data'], 'description' | 'descriptionTitle'> {
  if (stage.outcome !== undefined) {
    return {
      description: stage.outcome,
      descriptionTitle: stage.outcome,
    };
  }
  if (stage.prompt_file !== undefined || stage.prompt === undefined) return {};
  const description = stage.prompt.split(/\r\n|\r|\n/, 1)[0]?.trim();
  return description ? { description, descriptionTitle: stage.prompt } : {};
}

function stageNode(
  stage: StageSpec,
  harness: string,
  place: { step: number; steps: number },
  { readOnly, runMode }: { readOnly: boolean; runMode: boolean },
): Unplaced<StageGraphNode> {
  return {
    id: stageNodeId(stage.id ?? stage.name),
    ariaLabel: stageLabel(stage, harness, place),
    type: 'stage',
    width: NODE_WIDTH.stage,
    height: stageCardHeight(runMode),
    data: {
      name: stage.name,
      agent: stage.agent,
      ...(gateOf(stage) === undefined ? {} : { gate: gateOf(stage) }),
      ...(noAgent(stage) ? { noAgent: true as const } : {}),
      harness,
      step: place.step,
      steps: place.steps,
      ...descriptionOf(stage),
      ...problemOf(stage),
      ...(runMode ? { runBlock: true as const } : {}),
      ...(stage.run === undefined ? {} : { run: stage.run }),
      ...(stage.attention === undefined ? {} : { attention: stage.attention }),
      ...(readOnly ? { readOnly: true as const } : {}),
    },
  };
}

/** A short name for a node, to say which nodes an edge joins. */
function titleOf(node: GraphNode): string {
  return node.type === 'intent' ? 'intent' : `stage ${node.data.name}`;
}

// One edge from each node to the next.
function chain(nodes: readonly GraphNode[]): GraphEdge[] {
  return nodes.slice(1).map((target, index) => {
    const source = nodes[index] ?? target;
    return {
      id: `${source.id}->${target.id}`,
      ariaLabel: `Run order from ${titleOf(source)} to ${titleOf(target)}`,
      source: source.id,
      target: target.id,
      sourceHandle: SEQUENCE_OUT,
      targetHandle: SEQUENCE_IN,
    };
  });
}

// The same pattern as `designer/core/reference-pattern.ts`, which the graph
// core may not import: change both together.
const REFERENCE = /\{([a-z0-9][a-z0-9-]*)\.([a-z][a-z0-9-]*)\}/g;

function dataLinks(stages: readonly StageSpec[]): GraphEdge[] {
  const places = new Map(stages.map((stage, index) => [stage.name, index]));
  return stages.flatMap((target, targetIndex) => {
    if (!target.prompt) return [];
    return [...target.prompt.matchAll(REFERENCE)].flatMap(
      (match, referenceIndex) => {
        const sourceIndex = places.get(match[1]!);
        const output = match[2]!;
        const source =
          sourceIndex === undefined ? undefined : stages[sourceIndex];
        if (
          sourceIndex === undefined ||
          sourceIndex > targetIndex ||
          !Object.hasOwn(source?.outputs ?? {}, output)
        )
          return [];
        const at = match.index ?? 0;
        const lineStart = target.prompt!.lastIndexOf('\n', at - 1) + 1;
        const nextBreak = target.prompt!.indexOf('\n', at);
        const lineEnd = nextBreak < 0 ? target.prompt!.length : nextBreak;
        const generated =
          target.prompt!.slice(lineStart, lineEnd) ===
          `Read {${source!.name}.${output}}.`;
        return [
          {
            id: `data-${source!.id ?? source!.name}-${target.id ?? target.name}-${output}-${referenceIndex}`,
            ariaLabel: `Output ${output} from stage ${source!.name} to stage ${target.name}`,
            source: stageNodeId(source!.id ?? source!.name),
            target: stageNodeId(target.id ?? target.name),
            sourceHandle: DATA_OUT,
            targetHandle: DATA_IN,
            output,
            label: output,
            ...(sourceIndex === targetIndex ? { type: 'data-loop' } : {}),
            ...(generated ? { generated: true } : {}),
          },
        ];
      },
    );
  });
}

/** The passes a loop takes when the file sets no `max_iterations`. */
const DEFAULT_PASSES = 3;

// One back edge from each tail to its entry, labelled with its passes. A tail
// whose entry is no earlier stage of the drawing has none: the check reports it.
function backLoops(stages: readonly StageSpec[]): GraphEdge[] {
  return stages.flatMap((tail, tailIndex) => {
    if (tail.on_fail === undefined) return [];
    const entryIndex = stages.findIndex(({ name }) => name === tail.on_fail);
    if (entryIndex < 0 || entryIndex > tailIndex) return [];
    const entry = stages[entryIndex]!;
    const passes = tail.max_iterations ?? DEFAULT_PASSES;
    const back =
      entryIndex === tailIndex
        ? 'back to itself'
        : `back to stage ${entry.name}`;
    return [
      {
        id: `loop-${tail.id ?? tail.name}`,
        ariaLabel: `Loop from stage ${tail.name} ${back}, up to ${passes} passes`,
        source: stageNodeId(tail.id ?? tail.name),
        target: stageNodeId(entry.id ?? entry.name),
        sourceHandle: LOOP_OUT,
        targetHandle: LOOP_IN,
        type: 'back-loop',
        label: `up to ${passes} passes`,
      },
    ];
  });
}

/**
 * Turns a workflow into what the canvas draws: the intent and the stages in
 * list order, in one column, joined by run-order edges, with a stop mark on
 * each stage that no other stage follows.
 */
export function buildGraph(spec: WorkflowSpec, harness: string): CanvasGraph {
  const nodes = stackDown<UnplacedNode>([
    intentNode(spec),
    ...spec.stages.map((stage, index) =>
      stageNode(
        stage,
        harness,
        { step: index + 1, steps: spec.stages.length },
        {
          readOnly: spec.readOnly === true,
          runMode: spec.runMode === true,
        },
      ),
    ),
  ]);
  const ordered = withStopMarks({ nodes, edges: chain(nodes) });
  return {
    ...ordered,
    edges: [
      ...ordered.edges,
      ...dataLinks(spec.stages),
      ...backLoops(spec.stages),
    ],
  };
}
