// SPDX-License-Identifier: Apache-2.0

/** The kind of a stage that waits for a person: the key of the file that names it. */
export type GateKind = 'human_review' | 'human_input';

/** The passes a loop takes when the file sets no `max_iterations`, as the contract has it. */
export const DEFAULT_PASSES = 3;

/** Where one stage of a run is, as its card draws it. */
export interface StageRunCard {
  /**
   * The state of the stage in this run. `unknown` is a stage the run named in
   * no event, drawn against a file that is not the run's own: whether it ran,
   * or was even in that run, is not something the page can say. A card with
   * no run at all is another thing again, and the card says that instead.
   */
  readonly state: 'pending' | 'running' | 'passed' | 'blocked' | 'unknown';
  /** The word for that state, as the run view says it. */
  readonly word: string;
  /**
   * How much of the bar is filled, from 0 to 1. It is left out while the
   * stage is at work: the run reports no share of a stage that is done.
   */
  readonly done?: number;
  /** The last console lines of the stage, oldest first. */
  readonly lines: readonly string[];
  /** True when earlier lines of the stage are not held. */
  readonly dropped?: boolean;
  /** Why there is no line, for a stage whose `lines` are empty. */
  readonly emptyNote?: string;
}

/** One stage to draw. */
export interface StageSpec {
  /**
   * What names the stage's node. It defaults to the name of the stage, which
   * is unique in a saved workflow. A workflow being edited may give two stages
   * one name for a moment, or change a name, so it gives an id that does not.
   */
  id?: string;
  name: string;
  agent: string;
  /** The kind of the stage: `agent`, or one that waits for a person. Left out, it is `agent`. */
  kind?: string;
  /** The Designer has a stage with no agent picked: a gate made an agent stage. */
  noAgent?: boolean;
  outcome?: string;
  prompt?: string;
  prompt_file?: string;
  outputs?: Readonly<Record<string, string>>;
  /** The stage this one goes back to when it fails: the entry of its loop. */
  on_fail?: string;
  /** The most passes of that loop; left out, the loop takes 3. */
  max_iterations?: number;
  /** Check findings placed on this stage card. */
  problems?: readonly string[];
  /** Where the stage is in the run being drawn, in Run mode. */
  run?: StageRunCard;
  /**
   * The run is waiting for the person at this stage: the words of the ribbon
   * the card draws to say so. `attentionFor` in `execution/core/attention.ts`
   * is where they come from.
   */
  attention?: string;
}

/** The part of a workflow that can be drawn. The API view satisfies it. */
export interface WorkflowSpec {
  name: string;
  intent: { outcome: string };
  /** The number of declared workflow parameters. */
  paramCount?: number;
  checkCount?: number;
  /** Nothing in the drawing can be edited, as in Run mode. */
  readOnly?: boolean;
  /**
   * The drawing follows a run, so every stage card keeps the room its run
   * state needs whether there is a run yet or not. A card that changed size
   * would make the drawing jump, and the canvas drops the edges of a node it
   * has to measure again, which leaves the run-order edges missing for a
   * frame or two.
   */
  runMode?: boolean;
  stages: readonly StageSpec[];
}

/** What the stop mark of a leaf stage shows once its part of the run is over. */
export type StopMarkState = 'passed' | 'blocked' | 'not-reached';

interface Placed {
  id: string;
  /** What a screen reader says for the node. */
  ariaLabel: string;
  position: { x: number; y: number };
  width: number;
  height: number;
  /**
   * The size the card draws at, stated rather than left for the canvas to
   * find. See `stackDown` for why a canvas that is not told it cannot draw
   * the edges between the cards.
   */
  measured: { width: number; height: number };
}

/** The start of the workflow: what it is meant to achieve. */
export type IntentGraphNode = Placed & {
  type: 'intent';
  data: {
    outcome: string;
    paramCount: number;
    checkCount: number;
    /** The counts are shown as text, with no control to edit them. */
    readOnly?: true;
  };
};

/** One unit of work, done by one agent on one harness, or a gate that asks a person. */
export type StageGraphNode = Placed & {
  type: 'stage';
  data: {
    name: string;
    agent: string;
    /** The stage waits for a person, as a review or an input, and draws a person mark in place of an agent glyph. */
    gate?: GateKind;
    /** An agent stage that has no agent picked; a gate made an agent stage again is one. */
    noAgent?: true;
    harness: string;
    /** Where the stage comes in run order, counting from one. */
    step: number;
    /** How many stages the workflow has, which `step` counts towards. */
    steps: number;
    /** The result this stage should produce, or its first prompt line. */
    description?: string;
    /** The full description, before the card cuts it to one line. */
    descriptionTitle?: string;
    /** A bounded summary of check findings placed on the card. */
    problem?: string;
    problemCount?: number;
    /** No stage follows this one, so the run ends here, at a stop mark. */
    endsRun?: true;
    /** What that stop mark shows; left out while the run may still reach it. */
    stopState?: StopMarkState;
    /** The card keeps the room a run needs, as it does in Run mode. */
    runBlock?: true;
    /** Where the stage is in the run being drawn; left out in Design. */
    run?: StageRunCard;
    /**
     * The run is waiting for the person at this stage, and these are the
     * words of the ribbon that says so. The card draws the ribbon over its
     * top edge and takes the attention outline, so the card keeps the height
     * the layout placed it at.
     */
    attention?: string;
    /**
     * Nothing on the card can be edited, so it draws no link handle. The
     * drawing it belongs to says so with `WorkflowSpec.readOnly`.
     */
    readOnly?: true;
  };
};

export type GraphNode = IntentGraphNode | StageGraphNode;

/** A node that has its content and size but is not placed yet. */
export type Unplaced<N extends GraphNode> = Omit<N, 'position' | 'measured'>;

/** Any kind of node, not placed yet. */
export type UnplacedNode = Unplaced<IntentGraphNode> | Unplaced<StageGraphNode>;

/** A run-order edge or a labelled stage-output edge. */
export interface GraphEdge {
  id: string;
  /** What a screen reader says for the edge. */
  ariaLabel: string;
  source: string;
  target: string;
  sourceHandle: typeof SEQUENCE_OUT | typeof DATA_OUT | typeof LOOP_OUT;
  targetHandle: typeof SEQUENCE_IN | typeof DATA_IN | typeof LOOP_IN;
  /**
   * Same-stage data links use a path that clears the stage card, and a
   * loop's back edge runs down the left side from its tail to its entry.
   */
  type?: 'data-loop' | 'back-loop';
  /** Data links carry an output reference; absent for run order. */
  output?: string;
  label?: string;
  /** True when the reference occupies the exact line created by the link action. */
  generated?: boolean;
}

/** What to draw: the intent, the stages under it, and the order edges. */
export interface CanvasGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/** The id of the port where a node's run order leaves it. */
export const SEQUENCE_OUT = 'sequence-out';
/** The id of the port where the previous node's run order arrives. */
export const SEQUENCE_IN = 'sequence-in';
/** The ids of the hidden ports a loop's back edge leaves its tail and reaches its entry at. */
export const LOOP_OUT = 'loop-out';
export const LOOP_IN = 'loop-in';
/** The id of a stage's output-link source port. */
export const DATA_OUT = 'data-out';
/** The id of a stage's output-link target port. */
export const DATA_IN = 'data-in';
