// SPDX-License-Identifier: Apache-2.0
/**
 * The two shipped search workflows have two copies each: the file the engine
 * builds into its binary, and the text this stub embeds. They must be the same
 * bytes, and both must pass the check the contract describes.
 */
// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MAX_TEXT_BYTES } from './contract.ts';
import { COMPREHENSIVE_SEARCH_TEXT } from './library-comprehensive-search.ts';
import { CONTEXT_GATHERING_TEXT } from './library-context-gathering.ts';
import { findLibrary, SHIPPED_LIBRARY } from './library.ts';
import { checkWorkflowText } from './validator.ts';

function fileOf(name: string): string {
  return readFileSync(
    fileURLToPath(
      new URL(`../../../workflow-engine/library/${name}.yml`, import.meta.url),
    ),
    'utf8',
  );
}

const ports = [
  { name: 'k-comprehensive-search', text: COMPREHENSIVE_SEARCH_TEXT },
  { name: 'k-context-gathering', text: CONTEXT_GATHERING_TEXT },
];

describe.each(ports)('the shipped $name workflow', ({ name, text }) => {
  const checked = checkWorkflowText(text, name);

  it('is the text of the file the engine ships, byte for byte', () => {
    expect(text).toBe(fileOf(name));
  });

  it('is what the Library advertises as its ready entry', () => {
    expect(findLibrary(`library/${name}`, SHIPPED_LIBRARY)?.text).toBe(
      fileOf(name),
    );
  });

  it('passes the check with no diagnostics', () => {
    expect(checked.diagnostics).toEqual([]);
    expect(checked.view).not.toBeNull();
  });

  it('is within the text limit of the contract', () => {
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(
      MAX_TEXT_BYTES,
    );
  });

  it('leaves out the name key, as a shipped source must', () => {
    expect(text).not.toMatch(/^name:/m);
    expect(checked.view?.name).toBe(name);
  });

  it('gives no stage to k-researcher, which cannot write its findings', () => {
    const agents = checked.view?.stages.map((stage) => stage.agent) ?? [];
    expect(agents).not.toContain('k-researcher');
    expect(agents.length).toBeGreaterThan(0);
  });

  it('declares every output a later stage references', () => {
    for (const stage of checked.view?.stages ?? []) {
      const declared = new Set(
        Object.entries(stage.outputs ?? {}).map(
          ([output]) => `{${stage.name}.${output}}`,
        ),
      );
      expect(declared.size).toBeGreaterThan(0);
      for (const reference of declared) {
        expect(stage.prompt).toContain(reference);
      }
    }
  });
});

describe('the shipped comprehensive search workflow', () => {
  const checked = checkWorkflowText(
    COMPREHENSIVE_SEARCH_TEXT,
    'k-comprehensive-search',
  );

  it('declares the params of the port, with search_target required', () => {
    const params = checked.view?.params ?? {};
    expect(Object.keys(params)).toEqual([
      'goal',
      'search_target',
      'search_scope',
      'project_root',
    ]);
    expect(params['search_target']?.required).toBe(true);
    expect(params['search_scope']?.default).toBe('both');
    expect(params['project_root']?.default).toBe('.');
  });

  it('runs the stages of the port in the order the plan gives them', () => {
    expect(checked.view?.stages.map((stage) => stage.name)).toEqual([
      'plan',
      'search-codebase',
      'search-docs',
      'synthesize',
    ]);
  });

  it('checks the summary the synthesis stage writes', () => {
    const synthesize = checked.view?.stages.at(-1);
    expect(synthesize?.name).toBe('synthesize');
    expect(synthesize?.outputs).toEqual({ results: 'search-results.md' });
    expect(checked.view?.intent.accept).toEqual([
      {
        id: 'scope-valid',
        run: [
          'grep',
          '-q',
          '-E',
          '^scope: (codebase|documentation|both)$',
          'search/scope-status.txt',
        ],
      },
      { id: 'results-written', file: 'search-results.md' },
    ]);
  });

  it('halts at the plan stage on a scope that is not one of the three', () => {
    const plan = checked.view?.stages[0];
    expect(plan?.name).toBe('plan');
    expect(plan?.outputs).toEqual({
      status: 'search/scope-status.txt',
      patterns: 'search/plan.md',
    });
    expect(plan?.done_when).toEqual(['scope-valid']);
  });

  it('passes each search to the synthesis through a declared output', () => {
    const byName = new Map(
      (checked.view?.stages ?? []).map((stage) => [stage.name, stage]),
    );

    expect(byName.get('search-codebase')?.outputs).toEqual({
      findings: 'search/findings-codebase.md',
    });
    expect(byName.get('search-docs')?.outputs).toEqual({
      findings: 'search/findings-documentation.md',
    });
    const synthesize = byName.get('synthesize')?.prompt;
    expect(synthesize).toContain('{search-codebase.findings}');
    expect(synthesize).toContain('{search-docs.findings}');
  });

  it('has each search read the scope itself, since no stage can be skipped', () => {
    const byName = new Map(
      (checked.view?.stages ?? []).map((stage) => [stage.name, stage]),
    );
    for (const stage of ['search-codebase', 'search-docs']) {
      expect(byName.get(stage)?.prompt).toContain('{run.search_scope}');
      expect(byName.get(stage)?.prompt).toContain('Search status:');
    }
  });
});

describe('the shipped context gathering workflow', () => {
  const checked = checkWorkflowText(
    CONTEXT_GATHERING_TEXT,
    'k-context-gathering',
  );

  it('declares the params of the port, with target required', () => {
    const params = checked.view?.params ?? {};
    expect(Object.keys(params)).toEqual([
      'goal',
      'target',
      'analysis_questions',
      'scope',
      'answers',
    ]);
    expect(params['target']?.required).toBe(true);
    expect(params['analysis_questions']?.required).toBeUndefined();
    expect(params['scope']?.required).toBeUndefined();
    expect(params['answers']?.required).toBeUndefined();
  });

  it('runs the stages of the port in the order the plan gives them', () => {
    expect(checked.view?.stages.map((stage) => stage.name)).toEqual([
      'gather',
      'questions',
      'complexity',
      'synthesize',
    ]);
  });

  it('gathers with one agent and judges what was gathered with another', () => {
    const agentOf = (name: string) =>
      checked.view?.stages.find((stage) => stage.name === name)?.agent;

    expect(agentOf('gather')).toBe('k-developer');
    for (const stage of ['questions', 'complexity', 'synthesize']) {
      expect(agentOf(stage)).toBe('k-architect');
    }
  });

  it('gates the synthesis on the summary it writes', () => {
    const synthesize = checked.view?.stages.at(-1);
    expect(synthesize?.name).toBe('synthesize');
    expect(synthesize?.outputs).toEqual({ summary: 'analysis-summary.md' });
    expect(synthesize?.done_when).toEqual(['analysis-written']);
    expect(checked.view?.intent.accept).toEqual([
      {
        id: 'questions-answered',
        run: [
          'grep',
          '-q',
          '-E',
          '^questions: all answered$',
          'context/questions-status.txt',
        ],
      },
      { id: 'analysis-written', file: 'analysis-summary.md' },
    ]);
  });

  it('halts at the questions stage on an unanswered question', () => {
    const questions = checked.view?.stages.find(
      (stage) => stage.name === 'questions',
    );
    expect(questions?.outputs).toEqual({
      status: 'context/questions-status.txt',
      answers: 'context/questions.md',
    });
    expect(questions?.done_when).toEqual(['questions-answered']);
  });

  it('carries what the left-out handoff step would have gated on', () => {
    const synthesize = checked.view?.stages.find(
      (stage) => stage.name === 'synthesize',
    );

    // A run that reaches the synthesis has answered every question.
    expect(synthesize?.prompt).not.toContain('Questions unanswered:');
    expect(synthesize?.prompt).toContain('`Recommendation:`');
    expect(synthesize?.prompt).toContain('{complexity.assessment}');
  });
});

describe('the Library rows of this release', () => {
  it('advertises every port that is written and every one that waits', () => {
    expect(SHIPPED_LIBRARY.map((entry) => entry.name)).toEqual([
      'library/k-adversarial-pull-request-review',
      'library/k-code-review-workflow',
      'library/k-codebase-analysis',
      'library/k-comprehensive-search',
      'library/k-context-gathering',
      'library/k-plan',
      'library/k-pre-cr-critique',
      'library/k-test-coverage-review',
      'library/k-verify',
      'library/k-code-cleanup',
      'library/k-design-doc-creation',
      'library/k-e2e-test-generation',
      'library/k-existing-design-review',
      'library/k-full-sdlc',
      'library/k-light-ui-testing',
      'library/k-principal-engineer-design-review',
      'library/kiro-spec-workflow',
    ]);
  });

  it('gives every planned row a sentence saying what it waits for', () => {
    const planned = SHIPPED_LIBRARY.filter(
      (entry) => entry.status === 'planned',
    );

    expect(planned).toHaveLength(8);
    for (const entry of planned) {
      expect(entry.waits).toMatch(/^The recipe needs .+\.$/);
      expect(entry.text).toBeUndefined();
    }
  });
});
