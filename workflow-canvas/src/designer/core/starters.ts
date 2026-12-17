// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_AGENT } from './draft';
import { scalar } from './scalar-text';

/** The version a workflow starts at, which the contract's check suggests. */
const FIRST_VERSION = '0.1.0';

interface StarterStage {
  readonly name: string;
  readonly agent: string;
  readonly outcome?: string;
  readonly prompt?: string;
  /** Output names and the paths the stage must leave behind, in order. */
  readonly outputs?: readonly (readonly [name: string, path: string])[];
  /** Check ids from `accept` that must pass before the stage does. */
  readonly doneWhen?: readonly string[];
}

/** One starter recipe, as the keys of the file it writes. */
export interface Starter {
  readonly id: string;
  /** What the tile calls it. */
  readonly title: string;
  /** One line on the tile saying what the file will hold. */
  readonly summary: string;
  /** The checks of `intent.accept`: an id and the file it tests. */
  readonly accept?: readonly (readonly [id: string, file: string])[];
  readonly stages: readonly StarterStage[];
}

const REVIEWER = 'k-quality-assurance';

/**
 * The starter recipes the New recipe wizard offers. Each one uses only the
 * keys of this release and runs its stages in sequence.
 */
export const STARTERS: readonly Starter[] = [
  {
    id: 'blank',
    title: 'Blank',
    summary: 'One stage, for a recipe you want to build yourself.',
    stages: [{ name: 'agent-1', agent: DEFAULT_AGENT }],
  },
  {
    id: 'draft-review',
    title: 'Draft then review',
    summary: 'Two stages: one does the work, the next reviews it.',
    stages: [
      {
        name: 'draft',
        agent: DEFAULT_AGENT,
        outcome: 'The first version of the work is done',
        prompt: 'Do the work the goal asks for.',
      },
      {
        name: 'review',
        agent: REVIEWER,
        outcome: 'The work is reviewed and its problems are listed',
        prompt: 'Review what the draft stage did and list what is wrong.',
      },
    ],
  },
  {
    id: 'build-test-fix',
    title: 'Build, test and fix',
    summary:
      'Three stages that pass a test report from one to the next, with a check on the file.',
    accept: [['test-report', 'TEST_REPORT.md']],
    stages: [
      {
        name: 'build',
        agent: DEFAULT_AGENT,
        outcome: 'The change the goal asks for is written',
        prompt: 'Make the change the goal asks for.',
      },
      {
        name: 'test',
        agent: REVIEWER,
        outcome: 'The tests are run and what failed is written down',
        prompt: 'Run the tests and write down what failed, with the command.',
        outputs: [['report', 'TEST_REPORT.md']],
        doneWhen: ['test-report'],
      },
      {
        name: 'fix',
        agent: DEFAULT_AGENT,
        outcome: 'Everything the report lists is fixed',
        prompt: 'Read {test.report} and fix everything it lists.',
      },
    ],
  },
];

/** The starter with this id, or the first one for an id no starter has. */
export function starterOf(id: string): Starter {
  return STARTERS.find((starter) => starter.id === id) ?? STARTERS[0]!;
}

// The agent a stage names: the one the starter asks for when the server lists
// it, else the first agent the server does list, so a new file never names an
// agent the run cannot find. An empty list leaves the starter's own choice in
// the text that is drawn for review, and the wizard refuses to create from it,
// because a server with no agent has none a run could use.
function agentIn(wanted: string, agents: readonly string[]): string {
  if (agents.length === 0 || agents.includes(wanted)) return wanted;
  return agents[0]!;
}

function stageLines(stage: StarterStage, agents: readonly string[]): string[] {
  const lines = [
    `  - name: ${stage.name}`,
    `    agent: ${agentIn(stage.agent, agents)}`,
  ];
  if (stage.outcome !== undefined) {
    lines.push(`    outcome: ${scalar(stage.outcome)}`);
  }
  if (stage.prompt !== undefined) {
    lines.push(`    prompt: ${scalar(stage.prompt)}`);
  }
  if (stage.outputs) {
    lines.push('    outputs:');
    for (const [name, path] of stage.outputs) {
      lines.push(`      ${name}: ${scalar(path)}`);
    }
  }
  if (stage.doneWhen) {
    lines.push('    done_when:');
    for (const id of stage.doneWhen) lines.push(`      - ${id}`);
  }
  return lines;
}

/**
 * The text a starter writes for this name and outcome: the smallest file that
 * holds its stages. The name and the outcome are both written as YAML scalars,
 * so a name the name rule allows but YAML reads as a number, a boolean or null
 * still reads back as the string the contract asks for.
 */
export function starterText(
  starter: Starter,
  {
    name,
    outcome,
    agents = [],
  }: {
    name: string;
    outcome: string;
    /** The agent ids `GET /api/agents` listed, in its order. */
    agents?: readonly string[];
  },
): string {
  const lines = [
    'format: konductor/1',
    `name: ${scalar(name)}`,
    `version: ${FIRST_VERSION}`,
    'intent:',
    `  outcome: ${scalar(outcome)}`,
  ];
  if (starter.accept) {
    lines.push('  accept:');
    for (const [id, file] of starter.accept) {
      lines.push(`    - id: ${id}`, `      file: ${scalar(file)}`);
    }
  }
  lines.push('stages:');
  for (const stage of starter.stages) {
    lines.push(...stageLines(stage, agents));
  }
  return `${lines.join('\n')}\n`;
}
