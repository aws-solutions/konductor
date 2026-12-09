// SPDX-License-Identifier: Apache-2.0

import { isMap } from 'yaml';
import { MAX_TEXT_BYTES } from './contract.ts';
import { ApiError } from './errors.ts';
import { CODE_REVIEW_WORKFLOW_TEXT } from './library-code-review-workflow.ts';
import { CODEBASE_ANALYSIS_TEXT } from './library-codebase-analysis.ts';
import { COMPREHENSIVE_SEARCH_TEXT } from './library-comprehensive-search.ts';
import { CONTEXT_GATHERING_TEXT } from './library-context-gathering.ts';
import { PLAN_TEXT } from './library-plan.ts';
import { PRE_CR_CRITIQUE_TEXT } from './library-pre-cr-critique.ts';
import { PRINCIPAL_ENGINEER_DESIGN_REVIEW_TEXT } from './library-principal-engineer-design-review.ts';
import { REVIEW_TEXT } from './library-review.ts';
import { TEST_COVERAGE_REVIEW_TEXT } from './library-test-coverage-review.ts';
import { VERIFY_TEXT } from './library-verify.ts';
import { entriesOf, parseDocuments } from './yaml-subset.ts';
import { checkWorkflowText } from './validator.ts';

const LIBRARY_NAME = /^library\/[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_ENTRIES = 100;
const MAX_TITLE = 120;
const MAX_DETAIL = 240;

interface LibraryRow {
  name: string;
  title: string;
  summary: string;
}

/** One workflow advertised by the shipped library. */
export type LibraryEntry = LibraryRow &
  ({ status: 'ready' } | { status: 'planned'; waits: string });

/** A shipped library row and its embedded source when ready. */
export type ShippedWorkflow = LibraryRow &
  (
    | { status: 'ready'; text: string; waits?: never }
    | { status: 'planned'; waits: string; text?: never }
  );

/** The sample library advertised by the stub. */
export const SHIPPED_LIBRARY: readonly ShippedWorkflow[] = [
  {
    name: 'library/k-adversarial-pull-request-review',
    title: 'Adversarial pull request review',
    summary: 'Review a pull request for security, integrity, and schema risks.',
    status: 'ready',
    text: REVIEW_TEXT,
  },
  {
    name: 'library/k-code-review-workflow',
    title: 'Code review workflow',
    summary:
      'Review the changed backend, frontend and infrastructure files with the skill that covers each, then critique the findings.',
    status: 'ready',
    text: CODE_REVIEW_WORKFLOW_TEXT,
  },
  {
    name: 'library/k-codebase-analysis',
    title: 'Codebase analysis',
    summary:
      'Report the architecture, principles, patterns, dependencies, quality and technical debt of a codebase, with diagrams.',
    status: 'ready',
    text: CODEBASE_ANALYSIS_TEXT,
  },
  {
    name: 'library/k-comprehensive-search',
    title: 'Comprehensive search',
    summary:
      'Search the codebase and the AWS documentation for a term and every variation of it.',
    status: 'ready',
    text: COMPREHENSIVE_SEARCH_TEXT,
  },
  {
    name: 'library/k-context-gathering',
    title: 'Context gathering',
    summary:
      'Gather the context an implementation needs, and say how complex the work is. It stops on an unanswered question and writes no plan or success criteria.',
    status: 'ready',
    text: CONTEXT_GATHERING_TEXT,
  },
  {
    name: 'library/k-plan',
    title: 'Work breakdown plan',
    summary:
      'Break an objective into tasks with success criteria, dependencies, owners and a buffered effort baseline.',
    status: 'ready',
    text: PLAN_TEXT,
  },
  {
    name: 'library/k-pre-cr-critique',
    title: 'Pre-review code critique',
    summary:
      'Critique local changes across six dimensions and decide each finding, changing no file. It decides every finding itself; there is no way to walk them one by one.',
    status: 'ready',
    text: PRE_CR_CRITIQUE_TEXT,
  },
  {
    name: 'library/k-principal-engineer-design-review',
    title: 'Principal engineer design review',
    summary:
      'Check a design document against the comments a principal engineer would leave, in up to five review rounds on a working copy.',
    status: 'ready',
    text: PRINCIPAL_ENGINEER_DESIGN_REVIEW_TEXT,
  },
  {
    name: 'library/k-test-coverage-review',
    title: 'Test coverage review',
    summary:
      'Find the gaps in the test coverage, plan the end-to-end and security tests for them when the scope is confirmed, and say whether the work is ready for release.',
    status: 'ready',
    text: TEST_COVERAGE_REVIEW_TEXT,
  },
  {
    name: 'library/k-verify',
    title: 'Verification with evidence',
    summary:
      "Build, test, lint and manually verify a change, and collect the evidence for each into one report. It runs the checkout's own scripts, so use it only on code you trust. It runs no CDK command.",
    status: 'ready',
    text: VERIFY_TEXT,
  },
  {
    name: 'library/k-code-cleanup',
    title: 'Code cleanup',
    summary:
      "Remove the generated slop from a branch's changed files, then review what is left.",
    status: 'planned',
    waits:
      'The recipe needs a way to hold a run to the files it may change (#543).',
  },
  {
    name: 'library/k-design-doc-creation',
    title: 'Design document creation',
    summary: 'Turn requirements into a reviewed design document.',
    status: 'planned',
    waits:
      'The recipe needs multi-turn human input, approval and revision gates, a maker-checker loop and a capped adversarial loop.',
  },
  {
    name: 'library/k-e2e-test-generation',
    title: 'End-to-end test generation',
    summary:
      'Crawl a deployed application and write end-to-end tests for what it found.',
    status: 'planned',
    waits:
      "The recipe needs a user-only start, browser stages that can write their findings, a person's approval of the discovered scope before it generates and commits tests, and a way to hold a run to the files it may change (#543).",
  },
  {
    name: 'library/k-existing-design-review',
    title: 'Existing design review',
    summary: 'Review a finished set of design artifacts across ten dimensions.',
    status: 'planned',
    waits:
      'The recipe needs a human gate to confirm which artifacts it reviews.',
  },
  {
    name: 'library/k-full-sdlc',
    title: 'Full software lifecycle',
    summary:
      'Take a feature from codebase analysis through design, implementation, review and tests.',
    status: 'planned',
    waits:
      'The recipe needs a user-only start, calls to other workflows, human gates, fix loops, per-feature conditions and parallel stages, durable session state, and a way to hold a run to the files it may change (#543).',
  },
  {
    name: 'library/k-light-ui-testing',
    title: 'Light UI testing',
    summary:
      'Discover a deployed page, write test prompts for it, and run them in a browser.',
    status: 'planned',
    waits:
      "The recipe needs a user-only start, browser stages that can write their findings, and a person's approval before its prompts run against a live page.",
  },
  {
    name: 'library/kiro-spec-workflow',
    title: 'Kiro spec workflow',
    summary:
      'Turn requirements and design notes into a spec: requirements, design and tasks.',
    status: 'planned',
    waits:
      'The recipe needs a human approval with a capped revise loop at each of its three steps, a choice of path and order, and a Kiro-native handoff that can resume.',
  },
];

function declaresName(text: string): boolean {
  const root = parseDocuments(text)[0]?.contents;
  return (
    isMap(root) && entriesOf(root).some((entry) => entry.keyText === 'name')
  );
}

function displayText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value !== '' &&
    [...value].length <= max &&
    !/[\r\n]/.test(value)
  );
}

function rowOf(value: unknown): ShippedWorkflow | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  const row = value as Record<string, unknown>;
  const { name, title, summary, status } = row;
  if (
    typeof name !== 'string' ||
    !LIBRARY_NAME.test(name) ||
    !displayText(title, MAX_TITLE) ||
    !displayText(summary, MAX_DETAIL)
  ) {
    return undefined;
  }
  if (
    status === 'ready' &&
    typeof row['text'] === 'string' &&
    !Object.hasOwn(row, 'waits')
  ) {
    return { name, title, summary, status, text: row['text'] };
  }
  if (
    status === 'planned' &&
    displayText(row['waits'], MAX_DETAIL) &&
    !Object.hasOwn(row, 'text')
  ) {
    return { name, title, summary, status, waits: row['waits'] };
  }
  return undefined;
}

function invalidReady(entry: ShippedWorkflow): boolean {
  if (entry.status !== 'ready') return false;
  if (new TextEncoder().encode(entry.text).length > MAX_TEXT_BYTES) return true;
  if (declaresName(entry.text)) return true;
  const name = entry.name.slice('library/'.length);
  return checkWorkflowText(entry.text, name).view === null;
}

/** The library rows in the order of their names, without workflow text. */
export function listLibrary(
  entries: readonly unknown[] = SHIPPED_LIBRARY,
): LibraryEntry[] {
  const rows = entries.flatMap((entry) => {
    const row = rowOf(entry);
    return row ? [row] : [];
  });
  const names = new Set(rows.map((entry) => entry.name));
  if (
    entries.length > MAX_ENTRIES ||
    rows.length !== entries.length ||
    names.size !== rows.length ||
    rows.some(invalidReady)
  ) {
    throw new ApiError(
      'io_error',
      'The server could not read or write its files.',
    );
  }
  const byName = (a: { name: string }, b: { name: string }) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  return [...rows].sort(byName).map((entry): LibraryEntry =>
    entry.status === 'ready'
      ? {
          name: entry.name,
          title: entry.title,
          summary: entry.summary,
          status: entry.status,
        }
      : {
          name: entry.name,
          title: entry.title,
          summary: entry.summary,
          status: entry.status,
          waits: entry.waits,
        },
  );
}

/** Finds one shipped workflow, including its text when it is ready. */
export function findLibrary(
  name: string,
  entries: readonly ShippedWorkflow[] = SHIPPED_LIBRARY,
): ShippedWorkflow | undefined {
  return entries.find((entry) => entry.name === name);
}
