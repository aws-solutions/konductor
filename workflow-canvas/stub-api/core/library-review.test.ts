// SPDX-License-Identifier: Apache-2.0
/**
 * The shipped review workflow has two copies: the file the engine builds into
 * its binary, and the text this stub embeds. They must be the same bytes, and
 * both must pass the check the contract describes.
 */
// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MAX_TEXT_BYTES } from './contract.ts';
import { REVIEW_TEXT } from './library-review.ts';
import { findLibrary, SHIPPED_LIBRARY } from './library.ts';
import { checkWorkflowText } from './validator.ts';

const PORT_FILE = fileURLToPath(
  new URL(
    '../../../workflow-engine/library/k-adversarial-pull-request-review.yml',
    import.meta.url,
  ),
);
const NAME = 'k-adversarial-pull-request-review';
const fileText = readFileSync(PORT_FILE, 'utf8');
const checked = checkWorkflowText(REVIEW_TEXT, NAME);

describe('the shipped review workflow', () => {
  it('is the text of the file the engine ships, byte for byte', () => {
    expect(REVIEW_TEXT).toBe(fileText);
  });

  it('is what the Library advertises as its ready entry', () => {
    expect(findLibrary(`library/${NAME}`, SHIPPED_LIBRARY)?.text).toBe(
      fileText,
    );
  });

  it('passes the check with no diagnostics', () => {
    expect(checked.diagnostics).toEqual([]);
    expect(checked.view).not.toBeNull();
  });

  it('is within the text limit of the contract', () => {
    expect(new TextEncoder().encode(REVIEW_TEXT).length).toBeLessThanOrEqual(
      MAX_TEXT_BYTES,
    );
  });

  it('leaves out the name key, as a shipped source must', () => {
    expect(REVIEW_TEXT).not.toMatch(/^name:/m);
    expect(checked.view?.name).toBe(NAME);
  });

  it('declares the params of the port, with diff_input or pr_url to give', () => {
    const params = checked.view?.params ?? {};
    expect(Object.keys(params)).toEqual([
      'goal',
      'diff_input',
      'pr_url',
      'output_file',
    ]);
    // Neither is required: the ingest stage stops a run that gives neither.
    expect(params['diff_input']?.required).toBeUndefined();
    expect(params['pr_url']?.required).toBeUndefined();
    expect(params['diff_input']?.description).toContain('Give this or pr_url.');
    expect(params['pr_url']?.description).toContain('Give this or diff_input.');
    expect(params['output_file']?.default).toBe('adversarial-review-report.md');
  });

  it('runs the stages of the port in the order the plan gives them', () => {
    expect(checked.view?.stages.map((stage) => stage.name)).toEqual([
      'ingest',
      'review-security',
      'review-integrity',
      'review-schema',
      'review-reuse',
      'validate',
      'filter',
      'verdict',
    ]);
  });

  it('has a different persona generating and checking the findings', () => {
    const agentOf = (name: string) =>
      checked.view?.stages.find((stage) => stage.name === name)?.agent;
    const generators = [
      'review-security',
      'review-integrity',
      'review-schema',
      'review-reuse',
    ];

    for (const stage of generators) expect(agentOf(stage)).toBe('k-developer');
    for (const stage of ['validate', 'filter', 'verdict']) {
      expect(agentOf(stage)).toBe('k-architect');
    }
  });

  it('gives no stage to k-researcher, which cannot write its findings', () => {
    const agents = checked.view?.stages.map((stage) => stage.agent) ?? [];
    expect(agents).not.toContain('k-researcher');
    expect(agents.length).toBeGreaterThan(0);
  });

  it('checks the report file the verdict stage writes', () => {
    const verdict = checked.view?.stages.at(-1);
    expect(verdict?.name).toBe('verdict');
    expect(verdict?.outputs).toEqual({
      report: 'adversarial-review-report.md',
    });
    expect(verdict?.done_when).toEqual(['report-written']);
    expect(checked.view?.intent.accept).toEqual([
      { id: 'report-written', file: 'adversarial-review-report.md' },
    ]);
  });

  it('fetches only a pull request URL, with read-only gh', () => {
    const ingest = checked.view?.stages.find(
      (stage) => stage.name === 'ingest',
    )?.prompt;
    expect(ingest).toContain(
      'When only pr_url is given and it fails the check, run no command, write no file, and end with',
    );
    expect(ingest).toContain(
      'If pr_url is also given and fails the check, do not stop',
    );
    expect(ingest).toContain(
      'When only pr_url is given and it passed the check, fetch the change from it once.',
    );
    expect(ingest).toContain('`gh auth status --hostname github.com`');
    expect(ingest).not.toContain('headRepository');
  });

  it('passes the findings between stages through declared outputs', () => {
    const byName = new Map(
      (checked.view?.stages ?? []).map((stage) => [stage.name, stage]),
    );

    expect(byName.get('ingest')?.outputs).toEqual({
      changes: 'adversarial-review/changes.md',
      context: 'adversarial-review/context.md',
      diff: 'adversarial-review/pr.diff',
    });
    // A param of the run reaches every stage, so a stage that judges the
    // change resolves it from the run's own input, or from the diff ingest
    // fetched when only pr_url was given.
    for (const stage of [
      'review-security',
      'review-integrity',
      'review-schema',
      'review-reuse',
      'validate',
    ]) {
      expect(byName.get(stage)?.prompt).toContain('{run.diff_input}');
      expect(byName.get(stage)?.prompt).toContain('{ingest.diff}');
      expect(byName.get(stage)?.prompt).toContain('{ingest.changes}');
    }
    for (const pass of ['security', 'integrity', 'schema', 'reuse']) {
      expect(byName.get(`review-${pass}`)?.outputs).toEqual({
        findings: `adversarial-review/findings-${pass}.md`,
      });
    }
    expect(byName.get('validate')?.prompt).toContain(
      '{review-security.findings}',
    );
    expect(byName.get('filter')?.prompt).toContain('{validate.verdicts}');
    expect(byName.get('verdict')?.prompt).toContain('{filter.findings}');
  });

  it('keeps the rejection log out of the file the verdict counts from', () => {
    const filter = checked.view?.stages.find(
      (stage) => stage.name === 'filter',
    );

    expect(filter?.outputs).toEqual({
      findings: 'adversarial-review/filtered.md',
      log: 'adversarial-review/filter-log.md',
    });
    expect(filter?.prompt).toContain('{filter.log}');
  });
});
