// SPDX-License-Identifier: Apache-2.0
/**
 * The shipped planning workflow has two copies: the file the engine builds
 * into its binary, and the text this stub embeds. They must be the same bytes,
 * and both must pass the check the contract describes.
 */
// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MAX_TEXT_BYTES } from './contract.ts';
import { PLAN_TEXT } from './library-plan.ts';
import { findLibrary, SHIPPED_LIBRARY } from './library.ts';
import { checkWorkflowText } from './validator.ts';

const PORT_FILE = fileURLToPath(
  new URL('../../../workflow-engine/library/k-plan.yml', import.meta.url),
);
const NAME = 'k-plan';
const fileText = readFileSync(PORT_FILE, 'utf8');
const checked = checkWorkflowText(PLAN_TEXT, NAME);

describe('the shipped planning workflow', () => {
  it('is the text of the file the engine ships, byte for byte', () => {
    expect(PLAN_TEXT).toBe(fileText);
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
    expect(new TextEncoder().encode(PLAN_TEXT).length).toBeLessThanOrEqual(
      MAX_TEXT_BYTES,
    );
  });

  it('leaves out the name key, as a shipped source must', () => {
    expect(PLAN_TEXT).not.toMatch(/^name:/m);
    expect(checked.view?.name).toBe(NAME);
  });

  it('declares the params of the port, with objective required', () => {
    const params = checked.view?.params ?? {};
    expect(Object.keys(params)).toEqual([
      'goal',
      'objective',
      'scope',
      'constraints',
      'output_file',
    ]);
    expect(params['objective']?.required).toBe(true);
    expect(params['scope']?.required).toBeUndefined();
    expect(params['constraints']?.required).toBeUndefined();
    expect(params['output_file']?.default).toBe('work-plan.md');
  });

  it('runs the stages of the port in the order the SOP gives them', () => {
    expect(checked.view?.stages.map((stage) => stage.name)).toEqual([
      'criteria',
      'tasks',
      'dependencies',
      'assign',
      'estimate',
      'plan',
    ]);
  });

  it('gives every stage to k-tpm, which the SOP delegates its projection to', () => {
    const agents = checked.view?.stages.map((stage) => stage.agent) ?? [];
    expect(agents).toEqual(Array.from({ length: 6 }, () => 'k-tpm'));
  });

  it('checks the plan file the last stage writes', () => {
    const plan = checked.view?.stages.at(-1);
    expect(plan?.name).toBe('plan');
    expect(plan?.outputs).toEqual({ document: 'work-plan.md' });
    expect(plan?.done_when).toEqual(['plan-written']);
    expect(checked.view?.intent.accept).toEqual([
      {
        id: 'criteria-defined',
        run: [
          'grep',
          '-q',
          '-E',
          '^criteria: defined$',
          'plan/criteria-status.txt',
        ],
      },
      { id: 'plan-written', file: 'work-plan.md' },
    ]);
  });

  it('halts before the task breakdown when no criterion is defined', () => {
    const criteria = checked.view?.stages.find(
      (stage) => stage.name === 'criteria',
    );
    expect(criteria?.done_when).toEqual(['criteria-defined']);
  });

  it('passes each stage its predecessors through declared outputs', () => {
    const byName = new Map(
      (checked.view?.stages ?? []).map((stage) => [stage.name, stage]),
    );

    expect(byName.get('criteria')?.outputs).toEqual({
      status: 'plan/criteria-status.txt',
      'success-criteria': 'plan/success-criteria.md',
    });
    expect(byName.get('tasks')?.outputs).toEqual({
      breakdown: 'plan/tasks.md',
    });
    expect(byName.get('dependencies')?.outputs).toEqual({
      map: 'plan/dependencies.md',
    });
    expect(byName.get('assign')?.outputs).toEqual({
      assignments: 'plan/assignments.md',
    });
    expect(byName.get('estimate')?.outputs).toEqual({
      timeline: 'plan/timeline.md',
    });

    expect(byName.get('tasks')?.prompt).toContain(
      '{criteria.success-criteria}',
    );
    expect(byName.get('dependencies')?.prompt).toContain('{tasks.breakdown}');
    expect(byName.get('assign')?.prompt).toContain('{dependencies.map}');
    expect(byName.get('estimate')?.prompt).toContain('{assign.assignments}');
    expect(byName.get('plan')?.prompt).toContain('{estimate.timeline}');
  });
});
