// SPDX-License-Identifier: Apache-2.0
/**
 * The shipped test coverage review workflow has two copies: the file the engine
 * builds into its binary, and the text this stub embeds. They must be the same
 * bytes, and both must pass the check the contract describes.
 */
// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MAX_TEXT_BYTES } from './contract.ts';
import { findLibrary, SHIPPED_LIBRARY } from './library.ts';
import { TEST_COVERAGE_REVIEW_TEXT } from './library-test-coverage-review.ts';
import { checkWorkflowText } from './validator.ts';

const PORT_FILE = fileURLToPath(
  new URL(
    '../../../workflow-engine/library/k-test-coverage-review.yml',
    import.meta.url,
  ),
);
const NAME = 'k-test-coverage-review';
const fileText = readFileSync(PORT_FILE, 'utf8');
const checked = checkWorkflowText(TEST_COVERAGE_REVIEW_TEXT, NAME);
const byName = new Map(
  (checked.view?.stages ?? []).map((stage) => [stage.name, stage]),
);

describe('the shipped test coverage review workflow', () => {
  it('is the text of the file the engine ships, byte for byte', () => {
    expect(TEST_COVERAGE_REVIEW_TEXT).toBe(fileText);
  });

  it('is what the Library advertises as a ready entry', () => {
    expect(findLibrary(`library/${NAME}`, SHIPPED_LIBRARY)?.text).toBe(
      fileText,
    );
  });

  it('passes the check with no diagnostics', () => {
    expect(checked.diagnostics).toEqual([]);
    expect(checked.view).not.toBeNull();
  });

  it('is within the text limit of the contract', () => {
    expect(
      new TextEncoder().encode(TEST_COVERAGE_REVIEW_TEXT).length,
    ).toBeLessThanOrEqual(MAX_TEXT_BYTES);
  });

  it('leaves out the name key, as a shipped source must', () => {
    expect(TEST_COVERAGE_REVIEW_TEXT).not.toMatch(/^name:/m);
    expect(checked.view?.name).toBe(NAME);
  });

  it('asks for the e2e planning answer before the run starts', () => {
    const params = checked.view?.params ?? {};
    expect(Object.keys(params)).toEqual([
      'goal',
      'source_dir',
      'test_dir',
      'e2e_planning',
      'dry_run',
      'stories_file',
      'design_file',
      'output_dir',
    ]);
    expect(params['source_dir']?.required).toBe(true);
    expect(params['test_dir']?.required).toBe(true);
    expect(params['e2e_planning']?.required).toBe(true);
    expect(params['e2e_planning']?.default).toBeUndefined();
    expect(params['dry_run']?.required).toBeUndefined();
    expect(params['dry_run']?.default).toBe('false');
    expect(params['stories_file']?.required).toBeUndefined();
    expect(params['design_file']?.required).toBeUndefined();
    expect(params['output_dir']?.default).toBe('test-coverage-review/');
    // No enum type exists, so the description names the two words it reads.
    expect(params['e2e_planning']?.description).toContain(
      'Write plan or skip.',
    );
  });

  it('runs one stage per step of its SOP, in the SOP order', () => {
    expect(checked.view?.stages.map((stage) => stage.name)).toEqual([
      'discover',
      'coverage',
      'confirm',
      'e2e-strategy',
      'security-tests',
      'report',
      'present',
    ]);
  });

  it('scans with one agent and reviews with the one whose SOP this is', () => {
    expect(byName.get('discover')?.agent).toBe('k-developer');
    for (const stage of [
      'coverage',
      'confirm',
      'e2e-strategy',
      'security-tests',
      'report',
      'present',
    ]) {
      expect(byName.get(stage)?.agent).toBe('k-quality-assurance');
    }
    const agents = checked.view?.stages.map((stage) => stage.agent) ?? [];
    expect(agents).not.toContain('k-researcher');
  });

  it('names the skill the SOP gives each of its three delegating steps', () => {
    for (const [stage, skill] of [
      ['coverage', 'test-coverage-analysis'],
      ['e2e-strategy', 'e2e-test-strategy'],
      ['security-tests', 'security-test-generation'],
    ] as const) {
      const prompt = byName.get(stage)?.prompt ?? '';
      expect(prompt).toContain('Load the skill');
      expect(prompt).toContain(`\`${skill}\``);
    }
    for (const stage of ['discover', 'confirm', 'report', 'present']) {
      expect(byName.get(stage)?.prompt).not.toContain('Load the skill');
    }
  });

  it('reads each of the three gates from a status file with grep', () => {
    expect(checked.view?.intent.accept).toEqual([
      {
        id: 'directories-found',
        run: [
          'grep',
          '-q',
          '-E',
          '^directories: found$',
          'coverage/discover-status.txt',
        ],
      },
      {
        id: 'answer-given',
        run: [
          'grep',
          '-q',
          '-E',
          '^answer: (plan|skip)$',
          'coverage/discover-status.txt',
        ],
      },
      {
        id: 'scope-decided',
        run: [
          'grep',
          '-q',
          '-E',
          '^scope: (confirmed|declined)$',
          'coverage/scope-status.txt',
        ],
      },
      { id: 'report-written', file: 'test-coverage-review-report.md' },
    ]);
    expect(byName.get('discover')?.done_when).toEqual([
      'directories-found',
      'answer-given',
    ]);
    expect(byName.get('confirm')?.done_when).toEqual(['scope-decided']);
    expect(byName.get('report')?.done_when).toEqual(['report-written']);
  });

  it('keeps each status line in the stage its own check reads it from', () => {
    expect(byName.get('discover')?.outputs).toEqual({
      status: 'coverage/discover-status.txt',
      findings: 'coverage/discovery.md',
    });
    expect(byName.get('confirm')?.outputs).toEqual({
      status: 'coverage/scope-status.txt',
      summary: 'coverage/gap-summary.md',
    });
    const confirm = byName.get('confirm')?.prompt ?? '';
    expect(confirm).toContain('{run.e2e_planning}');
    expect(confirm).toContain('`scope: confirmed`');
    expect(confirm).toContain('`scope: declined`');
    expect(confirm).toContain('`scope: invalid` for any other value');
    expect(confirm).not.toContain('scope_confirmed');
  });

  it('stops at discover on an answer that is neither plan nor skip', () => {
    const discover = byName.get('discover')?.prompt ?? '';
    expect(discover).toContain(
      'First read {run.e2e_planning} with the spaces around it removed and in any case',
    );
    expect(discover).toContain('`answer: invalid (<the value>)`');
    expect(discover).toContain(
      '`e2e_planning must be plan or skip. Start the run again with one of them.`',
    );
    expect(byName.get('confirm')?.prompt).toContain(
      'Read {run.e2e_planning} as the discover stage did, with the spaces around it removed and in any case.',
    );
  });

  it('tells an unevaluated security pass apart from a clean one', () => {
    const security = byName.get('security-tests')?.prompt ?? '';
    expect(security).toContain(
      '`Security findings: <N> critical, <N> important`',
    );
    expect(security).toContain(
      '`Security findings: NOT EVALUATED (task list only, no test content)`',
    );
    for (const stage of ['report', 'present']) {
      expect(byName.get(stage)?.prompt).toContain('NOT EVALUATED');
    }
  });

  it('copies every report where the run asked and checks the fixed path', () => {
    expect(byName.get('report')?.outputs).toEqual({
      document: 'test-coverage-review-report.md',
    });
    for (const stage of [
      'coverage',
      'e2e-strategy',
      'security-tests',
      'report',
    ]) {
      expect(byName.get(stage)?.prompt).toContain('{run.output_dir}');
    }
  });

  it('declares every output a later stage references, where it has one', () => {
    for (const stage of checked.view?.stages ?? []) {
      for (const output of Object.keys(stage.outputs ?? {})) {
        expect(stage.prompt).toContain(`{${stage.name}.${output}}`);
      }
    }
    // The presenting step produces no artifact: the report already carries the
    // recommendation, and a second file could disagree with the first.
    expect(byName.get('present')?.outputs).toBeUndefined();
  });
});
