// SPDX-License-Identifier: Apache-2.0
/**
 * The two shipped review-and-analysis workflows have two copies each: the file
 * the engine builds into its binary, and the text this stub embeds. They must be
 * the same bytes, and both must pass the check the contract describes.
 */
// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MAX_TEXT_BYTES } from './contract.ts';
import { CODE_REVIEW_WORKFLOW_TEXT } from './library-code-review-workflow.ts';
import { CODEBASE_ANALYSIS_TEXT } from './library-codebase-analysis.ts';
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
  { name: 'k-code-review-workflow', text: CODE_REVIEW_WORKFLOW_TEXT },
  { name: 'k-codebase-analysis', text: CODEBASE_ANALYSIS_TEXT },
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

describe('the shipped code review workflow', () => {
  const checked = checkWorkflowText(
    CODE_REVIEW_WORKFLOW_TEXT,
    'k-code-review-workflow',
  );
  const byName = new Map(
    (checked.view?.stages ?? []).map((stage) => [stage.name, stage]),
  );

  it('declares the params of the port, with source_dir defaulting to the project root', () => {
    const params = checked.view?.params ?? {};
    expect(Object.keys(params)).toEqual([
      'goal',
      'source_dir',
      'review_type',
      'environment',
      'cr_url',
      'base_branch',
      'output_file',
    ]);
    expect(params['source_dir']?.required).toBeUndefined();
    expect(params['source_dir']?.default).toBe('.');
    expect(params['review_type']?.default).toBe('all');
    expect(params['cr_url']?.required).toBeUndefined();
    // No param type exists for a closed set of values, so the description
    // names the literals the stages read.
    expect(params['review_type']?.description).toContain(
      'backend, frontend, infra or all',
    );
    expect(params['environment']?.description).toContain(
      'Development, Staging or Production',
    );
    expect(params['output_file']?.default).toBe('code-review-report.md');
  });

  it('runs the stages of the port in the order the SOP gives them', () => {
    expect(checked.view?.stages.map((stage) => stage.name)).toEqual([
      'discover',
      'categorize',
      'review-backend',
      'review-frontend',
      'review-infra',
      'consolidate',
      'critique',
      'report',
    ]);
  });

  it('critiques the findings with an agent that wrote none of them', () => {
    expect(byName.get('critique')?.agent).toBe('k-architect');
    for (const stage of [
      'discover',
      'categorize',
      'review-backend',
      'review-frontend',
      'review-infra',
      'consolidate',
      'report',
    ]) {
      expect(byName.get(stage)?.agent).toBe('k-developer');
    }
  });

  it('names one review skill per category, and no other', () => {
    for (const [stage, skill] of [
      ['review-backend', 'backend-review'],
      ['review-frontend', 'frontend-review'],
      ['review-infra', 'infra-validation'],
    ] as const) {
      const prompt = byName.get(stage)?.prompt ?? '';
      expect(prompt).toContain('Load the skill');
      expect(prompt).toContain(`\`${skill}\``);
    }
    for (const stage of checked.view?.stages ?? []) {
      if (stage.name.startsWith('review-')) continue;
      expect(stage.prompt).not.toContain('Load the skill');
    }
  });

  it('has each review read the scope itself, since no stage can be skipped', () => {
    for (const stage of ['review-backend', 'review-frontend', 'review-infra']) {
      const prompt = byName.get(stage)?.prompt ?? '';
      expect(prompt).toContain('{run.review_type}');
      expect(prompt).toContain('Review status:');
    }
  });

  it('carries which categories ran to the report on one line', () => {
    expect(byName.get('consolidate')?.prompt).toContain(
      '`Categories reviewed: backend <status>, frontend <status>, infra <status>`',
    );
    expect(byName.get('critique')?.prompt).toContain(
      'Copy the `Categories reviewed:` line of {consolidate.findings}',
    );
    expect(byName.get('report')?.prompt).toContain(
      '`Categories reviewed:` line of {critique.findings}',
    );
  });

  it('keeps the rejection log out of the file the report counts from', () => {
    expect(byName.get('critique')?.outputs).toEqual({
      findings: 'review/critiqued.md',
      log: 'review/critique-log.md',
    });
    expect(byName.get('report')?.prompt).toContain(
      'Count nothing out of {critique.log}',
    );
  });

  it('writes the adversarial handoff of the step it leaves out', () => {
    expect(byName.get('report')?.outputs).toEqual({
      document: 'code-review-report.md',
      handoff: 'review/adversarial-handoff.md',
    });
    const prompt = byName.get('report')?.prompt ?? '';
    expect(prompt).toContain('k-adversarial-pull-request-review');
    expect(prompt).toContain('{run.cr_url}');
    expect(prompt).toContain('`Adversarial pass: skipped (frontend only)`');
  });

  it('checks the report the last stage writes', () => {
    expect(byName.get('report')?.done_when).toEqual(['report-written']);
    expect(checked.view?.intent.accept).toEqual([
      { id: 'report-written', file: 'code-review-report.md' },
    ]);
  });
});

describe('the shipped codebase analysis workflow', () => {
  const checked = checkWorkflowText(
    CODEBASE_ANALYSIS_TEXT,
    'k-codebase-analysis',
  );
  const byName = new Map(
    (checked.view?.stages ?? []).map((stage) => [stage.name, stage]),
  );

  it('declares the SOP params, focus_areas included', () => {
    const params = checked.view?.params ?? {};
    expect(Object.keys(params)).toEqual([
      'goal',
      'codebase_path',
      'focus_areas',
      'output_file',
    ]);
    expect(params['focus_areas']?.default).toBe('all');
    expect(params['codebase_path']?.default).toBe('.');
    expect(params['output_file']?.default).toBe('codebase-analysis.md');
  });

  it('runs one stage per step of its SOP, in the SOP order', () => {
    expect(checked.view?.stages.map((stage) => stage.name)).toEqual([
      'resolve',
      'map',
      'architecture',
      'solid',
      'patterns',
      'dependencies',
      'quality',
      'security',
      'debt',
      'report',
    ]);
  });

  it('gives every stage to k-developer, whose SOP this is', () => {
    const agents = checked.view?.stages.map((stage) => stage.agent) ?? [];
    expect(agents).toEqual(Array.from({ length: 10 }, () => 'k-developer'));
  });

  it('refuses to proceed past a path with no codebase, with a check', () => {
    expect(byName.get('resolve')?.done_when).toEqual([
      'codebase-resolved',
      'focus-areas-valid',
    ]);
    expect(byName.get('resolve')?.outputs).toEqual({
      status: 'analysis/resolve-status.txt',
      focus: 'analysis/focus-status.txt',
      header: 'analysis/header.md',
    });
    expect(checked.view?.intent.accept).toEqual([
      {
        id: 'codebase-resolved',
        run: [
          'grep',
          '-q',
          '-E',
          '^codebase: resolved$',
          'analysis/resolve-status.txt',
        ],
      },
      {
        id: 'focus-areas-valid',
        run: [
          'grep',
          '-q',
          '-E',
          '^focus: (all|(architecture|solid|patterns|dependencies|security|performance|testing|debt)(, (architecture|solid|patterns|dependencies|security|performance|testing|debt))*)$',
          'analysis/focus-status.txt',
        ],
      },
      { id: 'analysis-written', file: 'codebase-analysis.md' },
    ]);
  });

  it('gives each section its own file, since nine cannot share one path', () => {
    for (const [stage, path] of [
      ['map', 'analysis/codebase-map.md'],
      ['architecture', 'analysis/architecture.md'],
      ['solid', 'analysis/solid.md'],
      ['patterns', 'analysis/patterns.md'],
      ['dependencies', 'analysis/dependencies.md'],
      ['quality', 'analysis/quality.md'],
      ['security', 'analysis/security.md'],
      ['debt', 'analysis/debt.md'],
    ] as const) {
      expect(byName.get(stage)?.outputs).toEqual({ section: path });
    }
  });

  it('assembles the report from every section and the resolved header', () => {
    const prompt = byName.get('report')?.prompt ?? '';
    expect(prompt).toContain('{resolve.header}');
    for (const stage of [
      'map',
      'architecture',
      'solid',
      'patterns',
      'dependencies',
      'quality',
      'security',
      'debt',
    ]) {
      expect(prompt).toContain(`{${stage}.section}`);
    }
    expect(prompt).toContain('{run.output_file}');
    expect(byName.get('report')?.outputs).toEqual({
      document: 'codebase-analysis.md',
    });
    expect(byName.get('report')?.done_when).toEqual(['analysis-written']);
  });
});

describe('the Library rows of this release', () => {
  // `library-search-ports.test.ts` holds the row names themselves. This holds
  // the order they are listed in, which no single row can carry.
  it('lists the ready rows before the planned ones, each group by name', () => {
    const ready = SHIPPED_LIBRARY.filter(
      (entry) => entry.status === 'ready',
    ).map((entry) => entry.name);
    const planned = SHIPPED_LIBRARY.filter(
      (entry) => entry.status === 'planned',
    ).map((entry) => entry.name);

    expect(SHIPPED_LIBRARY.map((entry) => entry.name)).toEqual([
      ...ready,
      ...planned,
    ]);
    expect(ready).toEqual([...ready].sort());
    expect(planned).toEqual([...planned].sort());
    expect(ready).toHaveLength(10);
  });
});
