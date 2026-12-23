// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { NO_OUTCOME, buildGraph, stageNodeId } from './build-graph';
import { NODE_GAP, NODE_HEIGHT, NODE_WIDTH } from './layout';
import type { WorkflowSpec } from './model';

const HELLO: WorkflowSpec = {
  name: 'hello',
  intent: { outcome: 'Add a greeting to the README' },
  stages: [
    { name: 'draft', agent: 'k-developer' },
    { name: 'review', agent: 'k-quality-assurance' },
  ],
};

describe('buildGraph', () => {
  it('draws the intent, then each stage in list order', () => {
    const { nodes } = buildGraph(HELLO, 'kiro-cli');

    expect(nodes.map((node) => [node.id, node.type])).toEqual([
      ['intent', 'intent'],
      ['stage-draft', 'stage'],
      ['stage-review', 'stage'],
    ]);
  });

  it('marks the last stage as the one the run ends after', () => {
    const { nodes } = buildGraph(HELLO, 'kiro-cli');

    expect(nodes.at(-1)).toMatchObject({ data: { endsRun: true } });
    expect(nodes[1]?.data).not.toHaveProperty('endsRun');
  });

  it('keeps the order of the stages as the workflow lists them', () => {
    const reversed = { ...HELLO, stages: [...HELLO.stages].reverse() };

    const ids = buildGraph(reversed, 'kiro-cli').nodes.map((node) => node.id);

    expect(ids).toEqual(['intent', 'stage-review', 'stage-draft']);
  });

  it('gives the intent its outcome', () => {
    const [intent] = buildGraph(HELLO, 'kiro-cli').nodes;

    expect(intent?.data).toEqual({
      outcome: 'Add a greeting to the README',
      paramCount: 0,
      checkCount: 0,
    });
  });

  it('gives each stage its name, its agent, the harness and its step', () => {
    const stages = buildGraph(HELLO, 'kiro-cli').nodes.filter(
      (node) => node.type === 'stage',
    );

    expect(stages.map((node) => node.data)).toEqual([
      {
        name: 'draft',
        agent: 'k-developer',
        harness: 'kiro-cli',
        step: 1,
        steps: 2,
      },
      {
        name: 'review',
        agent: 'k-quality-assurance',
        harness: 'kiro-cli',
        step: 2,
        steps: 2,
        endsRun: true,
      },
    ]);
  });

  it('numbers the stages in run order, counting from one', () => {
    const stages = buildGraph(
      {
        name: 'three',
        intent: { outcome: 'x' },
        stages: [
          { name: 'a', agent: 'k-developer' },
          { name: 'b', agent: 'k-developer' },
          { name: 'c', agent: 'k-developer' },
        ],
      },
      'kiro-cli',
    ).nodes.filter((node) => node.type === 'stage');

    expect(stages.map((node) => [node.data.step, node.data.steps])).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });

  it('uses the stage outcome as its description', () => {
    const graph = buildGraph(
      {
        ...HELLO,
        stages: [
          {
            name: 'draft',
            agent: 'k-developer',
            outcome: 'A greeting in README.md',
            prompt: 'Write the greeting.',
          },
        ],
      },
      'kiro-cli',
    );

    expect(graph.nodes[1]?.data).toMatchObject({
      description: 'A greeting in README.md',
      descriptionTitle: 'A greeting in README.md',
    });
  });

  it('falls back to the first prompt line and keeps the full prompt as its title', () => {
    const graph = buildGraph(
      {
        ...HELLO,
        stages: [
          {
            name: 'draft',
            agent: 'k-developer',
            prompt: 'Write the greeting.\nKeep it short.',
          },
        ],
      },
      'kiro-cli',
    );

    expect(graph.nodes[1]?.data).toMatchObject({
      description: 'Write the greeting.',
      descriptionTitle: 'Write the greeting.\nKeep it short.',
    });
  });

  it('shows no prompt text when the stage reads a prompt file', () => {
    const graph = buildGraph(
      {
        ...HELLO,
        stages: [
          {
            name: 'draft',
            agent: 'k-developer',
            prompt_file: 'draft.md',
          },
        ],
      },
      'kiro-cli',
    );

    expect(graph.nodes[1]?.data).not.toHaveProperty('description');
  });

  it.each(['claude', 'fake', 'future-harness'])(
    'shows the harness %s as it is, in the node and its name',
    (harness) => {
      const [draft] = buildGraph(HELLO, harness).nodes.filter(
        (node) => node.type === 'stage',
      );

      expect(draft?.data).toMatchObject({ harness });
      expect(draft?.ariaLabel).toBe(
        `Stage draft, step 1 of 2, agent k-developer, harness ${harness}`,
      );
    },
  );

  it('names an intent with no outcome for a screen reader', () => {
    const { nodes } = buildGraph(
      { ...HELLO, intent: { outcome: ' ' } },
      'kiro-cli',
    );

    expect(nodes[0]?.ariaLabel).toBe(`Intent: ${NO_OUTCOME}`);
  });

  it('names each node for a screen reader', () => {
    const { nodes } = buildGraph(HELLO, 'kiro-cli');

    expect(nodes.map((node) => node.ariaLabel)).toEqual([
      'Intent: Add a greeting to the README',
      'Stage draft, step 1 of 2, agent k-developer, harness kiro-cli',
      'Stage review, step 2 of 2, agent k-quality-assurance, harness kiro-cli',
    ]);
  });

  it('names each edge by the nodes it joins, not by their ids', () => {
    const { edges } = buildGraph(HELLO, 'kiro-cli');

    expect(edges.map((edge) => edge.ariaLabel)).toEqual([
      'Run order from intent to stage draft',
      'Run order from stage draft to stage review',
    ]);
  });

  it('joins each node to the next with an edge, in list order', () => {
    const { edges } = buildGraph(HELLO, 'kiro-cli');

    expect(edges.map((edge) => [edge.source, edge.target])).toEqual([
      ['intent', 'stage-draft'],
      ['stage-draft', 'stage-review'],
    ]);
  });

  it('runs every edge from a sequence-out port to a sequence-in port', () => {
    const { edges } = buildGraph(HELLO, 'kiro-cli');

    for (const edge of edges) {
      expect(edge.sourceHandle).toBe('sequence-out');
      expect(edge.targetHandle).toBe('sequence-in');
    }
  });

  it('gives each edge an id that is not another edge’s id', () => {
    const ids = buildGraph(HELLO, 'kiro-cli').edges.map((edge) => edge.id);

    expect(new Set(ids).size).toBe(ids.length);
  });

  it('points every edge at nodes that exist', () => {
    const { nodes, edges } = buildGraph(HELLO, 'kiro-cli');
    const ids = new Set(nodes.map((node) => node.id));

    for (const edge of edges) {
      expect(ids.has(edge.source)).toBe(true);
      expect(ids.has(edge.target)).toBe(true);
    }
  });

  it('stacks the nodes down one centred column with a gap between them', () => {
    const { nodes } = buildGraph(HELLO, 'kiro-cli');

    expect(nodes.map((node) => node.position)).toEqual([
      { x: -NODE_WIDTH.intent / 2, y: 0 },
      { x: -NODE_WIDTH.stage / 2, y: NODE_HEIGHT.intent + NODE_GAP },
      {
        x: -NODE_WIDTH.stage / 2,
        y: NODE_HEIGHT.intent + NODE_HEIGHT.stage + 2 * NODE_GAP,
      },
    ]);
  });

  it('sizes each node by its kind', () => {
    const { nodes } = buildGraph(HELLO, 'kiro-cli');

    expect(nodes.map((node) => [node.width, node.height])).toEqual([
      [NODE_WIDTH.intent, NODE_HEIGHT.intent],
      [NODE_WIDTH.stage, NODE_HEIGHT.stage],
      [NODE_WIDTH.stage, NODE_HEIGHT.stage],
    ]);
  });

  it('states the size of every node, so the canvas keeps its port bounds', () => {
    const { nodes } = buildGraph(HELLO, 'kiro-cli');

    // A node handed over without this loses the bounds of its ports, and the
    // canvas then draws no edge from them until it has measured the card
    // again. The drawing is rebuilt whenever a run moves on, so the edges
    // would blink out through the whole run.
    expect(nodes.map((node) => node.measured)).toEqual(
      nodes.map((node) => ({ width: node.width, height: node.height })),
    );
  });

  it('draws a workflow with no stages as the intent on its own', () => {
    const { nodes, edges } = buildGraph({ ...HELLO, stages: [] }, 'kiro-cli');

    expect(nodes.map((node) => node.id)).toEqual(['intent']);
    expect(edges).toEqual([]);
  });

  it('does not change the workflow it is given', () => {
    const copy = structuredClone(HELLO);

    buildGraph(HELLO, 'kiro-cli');

    expect(HELLO).toEqual(copy);
  });

  it('gives a stage the same id every time', () => {
    expect(stageNodeId('draft')).toBe('stage-draft');
  });

  it('names a node from the id of its stage when the stage has one', () => {
    const graph = buildGraph(
      {
        ...HELLO,
        stages: [
          { id: 's1', name: 'draft', agent: 'k-developer' },
          { id: 's2', name: 'review', agent: 'k-quality-assurance' },
        ],
      },
      'kiro-cli',
    );

    expect(graph.nodes.map((node) => node.id)).toEqual([
      'intent',
      'stage-s1',
      'stage-s2',
    ]);
    expect(graph.nodes[1]).toMatchObject({ data: { name: 'draft' } });
  });

  it('keeps the nodes and edges apart when two stages share a name', () => {
    const graph = buildGraph(
      {
        ...HELLO,
        stages: [
          { id: 's1', name: 'same', agent: 'k-developer' },
          { id: 's2', name: 'same', agent: 'k-developer' },
        ],
      },
      'kiro-cli',
    );

    const ids = graph.nodes.map((node) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
    const edgeIds = graph.edges.map((edge) => edge.id);
    expect(new Set(edgeIds).size).toBe(edgeIds.length);
  });
});

describe('buildGraph, for stages that share a name', () => {
  const stages = [
    { id: 's1', name: 'review', agent: 'k-developer' },
    { id: 's2', name: 'review', agent: 'k-developer' },
    { id: 's3', name: 'ship', agent: 'k-developer' },
  ];

  it('names each of them with its place in the list', () => {
    const graph = buildGraph(
      { name: 'wf', intent: { outcome: 'x' }, stages },
      'kiro-cli',
    );

    expect(graph.nodes.map((node) => node.ariaLabel)).toEqual([
      'Intent: x',
      'Stage review, step 1 of 3, agent k-developer, harness kiro-cli',
      'Stage review, step 2 of 3, agent k-developer, harness kiro-cli',
      'Stage ship, step 3 of 3, agent k-developer, harness kiro-cli',
    ]);
  });
});

it('puts a stage problem in graph data and the accessible label', () => {
  const problem = 'The reference {plan.missing} names no output.';
  const graph = buildGraph(
    {
      name: 'broken',
      intent: { outcome: 'Fix it.' },
      stages: [
        {
          name: 'plan',
          agent: 'k-architect',
          problems: [problem],
        },
      ],
    },
    'kiro-cli',
  );
  expect(graph.nodes[1]).toMatchObject({
    ariaLabel: expect.stringContaining(problem),
    data: { problem, problemCount: 1 },
  });
});

it('bounds a high-count stage problem summary', () => {
  const problems = Array.from(
    { length: 1_000 },
    (_, index) => `Reference ${index} names no output.`,
  );
  const graph = buildGraph(
    {
      name: 'broken',
      intent: { outcome: 'Fix it.' },
      stages: [{ name: 'plan', agent: 'k-architect', problems }],
    },
    'kiro-cli',
  );
  expect(graph.nodes[1]).toMatchObject({
    ariaLabel: expect.stringContaining(
      'Reference 0 names no output. 999 more.',
    ),
    data: {
      problem: 'Reference 0 names no output. 999 more.',
      problemCount: 1_000,
    },
  });
  expect(graph.nodes[1]!.ariaLabel.length).toBeLessThan(150);
});

it('draws labelled data links for valid earlier output references', () => {
  const graph = buildGraph(
    {
      name: 'linked',
      intent: { outcome: 'Ship it.' },
      stages: [
        {
          id: 'a',
          name: 'plan',
          agent: 'k-architect',
          outputs: { design: 'DESIGN.md' },
        },
        {
          id: 'b',
          name: 'build',
          agent: 'k-developer',
          prompt: 'Read {plan.design}.',
        },
      ],
    },
    'kiro-cli',
  );
  expect(graph.edges).toContainEqual(
    expect.objectContaining({
      source: 'stage-a',
      target: 'stage-b',
      output: 'design',
      label: 'design',
      sourceHandle: 'data-out',
      targetHandle: 'data-in',
      generated: true,
    }),
  );
});

it('routes same-stage data links around the stage card', () => {
  const graph = buildGraph(
    {
      name: 'linked',
      intent: { outcome: 'Ship it.' },
      stages: [
        {
          id: 'a',
          name: 'plan',
          agent: 'k-architect',
          outputs: { design: 'DESIGN.md' },
          prompt: 'Read {plan.design}.',
        },
      ],
    },
    'kiro-cli',
  );

  expect(graph.edges.find((edge) => edge.output === 'design')).toMatchObject({
    source: 'stage-a',
    target: 'stage-a',
    type: 'data-loop',
  });
});

it.each([
  ['same-stage', 'Read {plan.design}.', 'plan', true],
  ['earlier-stage', 'Read {plan.design}.', 'build', true],
  ['later-stage', 'Read {build.artifact}.', 'plan', false],
  ['decimal braces', 'Keep {1.5} unchanged.', 'build', false],
  ['underscore name', 'Read {plan.bad_name}.', 'build', false],
  ['hyphenated names', 'Read {plan-one.design-file}.', 'build', true],
] as const)(
  'matches the contract boundary for %s references',
  (_, prompt, target, linked) => {
    const graph = buildGraph(
      {
        name: 'linked',
        intent: { outcome: 'Ship it.' },
        stages: [
          {
            id: 'a',
            name: 'plan',
            agent: 'k-architect',
            outputs: { design: 'DESIGN.md' },
            ...(target === 'plan' ? { prompt } : {}),
          },
          {
            id: 'b',
            name: 'plan-one',
            agent: 'k-architect',
            outputs: { 'design-file': 'DESIGN.md' },
          },
          {
            id: 'c',
            name: 'build',
            agent: 'k-developer',
            outputs: { artifact: 'BUILD.md' },
            ...(target === 'build' ? { prompt } : {}),
          },
        ],
      },
      'kiro-cli',
    );
    expect(graph.edges.some((edge) => edge.output !== undefined)).toBe(linked);
  },
);

it('draws each repeated valid reference', () => {
  const graph = buildGraph(
    {
      name: 'linked',
      intent: { outcome: 'Ship it.' },
      stages: [
        {
          id: 'a',
          name: 'plan',
          agent: 'k-architect',
          outputs: { design: 'DESIGN.md' },
        },
        {
          id: 'b',
          name: 'build',
          agent: 'k-developer',
          prompt: '{plan.design} then {plan.design}',
        },
      ],
    },
    'kiro-cli',
  );
  expect(graph.edges.filter((edge) => edge.output === 'design')).toHaveLength(
    2,
  );
});

it('marks a reference inside other prompt text as authored text', () => {
  const graph = buildGraph(
    {
      name: 'linked',
      intent: { outcome: 'Ship it.' },
      stages: [
        {
          id: 'a',
          name: 'plan',
          agent: 'k-architect',
          outputs: { design: 'DESIGN.md' },
        },
        {
          id: 'b',
          name: 'build',
          agent: 'k-developer',
          prompt: 'Use {plan.design} as input.',
        },
      ],
    },
    'kiro-cli',
  );

  expect(
    graph.edges.find((edge) => edge.output === 'design'),
  ).not.toHaveProperty('generated');
});

describe('buildGraph, a gate', () => {
  const spec: WorkflowSpec = {
    name: 'hello',
    intent: { outcome: 'Do it.' },
    stages: [
      { name: 'draft', agent: 'k-developer', kind: 'agent' },
      { name: 'approve', agent: '', kind: 'human_review' },
      { name: 'scope', agent: '', kind: 'human_input' },
    ],
  };

  it('marks a gate with its kind, and an agent stage with none', () => {
    const nodes = buildGraph(spec, 'kiro-cli').nodes;
    const gate = (id: string) => {
      const node = nodes.find((one) => one.id === id);
      return node?.type === 'stage' ? node.data.gate : undefined;
    };

    expect(gate('stage-draft')).toBeUndefined();
    expect(gate('stage-approve')).toBe('human_review');
    expect(gate('stage-scope')).toBe('human_input');
  });

  it('says in the name of the node that a gate waits for a person, and names no agent or harness for it', () => {
    const labels = buildGraph(spec, 'kiro-cli').nodes.map(
      (node) => node.ariaLabel,
    );

    expect(labels).toContain(
      'Stage approve, step 2 of 3, human review, waits for a person',
    );
    expect(labels).toContain(
      'Stage scope, step 3 of 3, human input, waits for a person',
    );
    expect(labels).toContain(
      'Stage draft, step 1 of 3, agent k-developer, harness kiro-cli',
    );
  });

  it('says that no agent is picked for an agent stage with none', () => {
    const labels = buildGraph(
      {
        ...spec,
        stages: [{ name: 'draft', agent: '', kind: 'agent', noAgent: true }],
      },
      'kiro-cli',
    ).nodes.map((node) => node.ariaLabel);

    expect(labels).toContain('Stage draft, step 1 of 1, no agent picked');
  });

  it('keeps the old name of a stage with no agent that the Designer did not mark', () => {
    const labels = buildGraph(
      { ...spec, stages: [{ name: 'draft', agent: '', kind: 'uses' }] },
      'kiro-cli',
    ).nodes.map((node) => node.ariaLabel);

    expect(labels).toContain(
      'Stage draft, step 1 of 1, agent , harness kiro-cli',
    );
  });
});
