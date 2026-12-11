// SPDX-License-Identifier: Apache-2.0
/**
 * The shipped verification workflow has two copies: the file the engine builds
 * into its binary, and the text this stub embeds. They must be the same bytes,
 * and both must pass the check the contract describes. It is also the first
 * shipped source with `run` checks, so the argv of each one is pinned here.
 */
// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MAX_TEXT_BYTES } from './contract.ts';
import { VERIFY_TEXT } from './library-verify.ts';
import { findLibrary, SHIPPED_LIBRARY } from './library.ts';
import { checkWorkflowText } from './validator.ts';

const PORT_FILE = fileURLToPath(
  new URL('../../../workflow-engine/library/k-verify.yml', import.meta.url),
);
const NAME = 'k-verify';
const fileText = readFileSync(PORT_FILE, 'utf8');
const checked = checkWorkflowText(VERIFY_TEXT, NAME);

describe('the shipped verification workflow', () => {
  it('is the text of the file the engine ships, byte for byte', () => {
    expect(VERIFY_TEXT).toBe(fileText);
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
    expect(new TextEncoder().encode(VERIFY_TEXT).length).toBeLessThanOrEqual(
      MAX_TEXT_BYTES,
    );
  });

  it('leaves out the name key, as a shipped source must', () => {
    expect(VERIFY_TEXT).not.toMatch(/^name:/m);
    expect(checked.view?.name).toBe(NAME);
  });

  it('declares the params of the port, with source_dir defaulting to the project root', () => {
    const params = checked.view?.params ?? {};
    expect(Object.keys(params)).toEqual([
      'goal',
      'source_dir',
      'success_criteria',
      'build_system',
      'output_file',
    ]);
    expect(params['source_dir']?.required).toBeUndefined();
    expect(params['source_dir']?.default).toBe('.');
    expect(params['success_criteria']?.required).toBeUndefined();
    // No param type exists for a closed set of values, so the description
    // names the literals the stage reads.
    expect(params['build_system']?.description).toContain('npm, cargo, go');
    expect(params['output_file']?.default).toBe('verification-evidence.md');
  });

  it('runs the stages of the port in the order the SOP gives them', () => {
    expect(checked.view?.stages.map((stage) => stage.name)).toEqual([
      'pre-check',
      'build',
      'tests',
      'lint',
      'manual',
      'evidence',
    ]);
  });

  it('gives every stage to k-developer, which runs build, test and lint commands', () => {
    const agents = checked.view?.stages.map((stage) => stage.agent) ?? [];
    expect(agents).toEqual(Array.from({ length: 6 }, () => 'k-developer'));
  });

  it('reads each gate from a status file with grep, not from prose', () => {
    expect(checked.view?.intent.accept).toEqual([
      {
        id: 'prerequisites-met',
        run: [
          'grep',
          '-q',
          '-E',
          '^prerequisites: met$',
          'verification/pre-check-status.txt',
        ],
      },
      {
        id: 'build-reported',
        run: [
          'grep',
          '-q',
          '-E',
          '^build: (pass|fail)$',
          'verification/build-status.txt',
        ],
      },
      {
        id: 'tests-reported',
        run: [
          'grep',
          '-q',
          '-E',
          '^tests: (pass|fail|not run)$',
          'verification/tests-status.txt',
        ],
      },
      {
        id: 'lint-reported',
        run: [
          'grep',
          '-q',
          '-E',
          '^lint: (pass|fail|skipped|not run)$',
          'verification/lint-status.txt',
        ],
      },
      {
        id: 'build-passed',
        run: [
          'grep',
          '-q',
          '-E',
          '^build: pass$',
          'verification/build-status.txt',
        ],
      },
      {
        id: 'tests-passed',
        run: [
          'grep',
          '-q',
          '-E',
          '^tests: pass$',
          'verification/tests-status.txt',
        ],
      },
      {
        id: 'lint-passed',
        run: [
          'grep',
          '-q',
          '-E',
          '^lint: (pass|skipped)$',
          'verification/lint-status.txt',
        ],
      },
      { id: 'evidence-written', file: 'verification-evidence.md' },
    ]);
  });

  it('gates every stage the SOP forbids proceeding past', () => {
    const byName = new Map(
      (checked.view?.stages ?? []).map((stage) => [stage.name, stage]),
    );

    expect(byName.get('pre-check')?.done_when).toEqual(['prerequisites-met']);
    // Steps 2 to 4 are judged on having reported, and the evidence stage holds
    // their gates after it writes the report, so a failure still gets one.
    expect(byName.get('build')?.done_when).toEqual(['build-reported']);
    expect(byName.get('tests')?.done_when).toEqual(['tests-reported']);
    expect(byName.get('lint')?.done_when).toEqual(['lint-reported']);
    expect(byName.get('evidence')?.done_when).toEqual([
      'evidence-written',
      'build-passed',
      'tests-passed',
      'lint-passed',
    ]);
    // Step 6 has no gate between stages: its status is prose the SOP shapes.
    expect(byName.get('manual')?.done_when).toBeUndefined();
  });

  it('keeps each status line apart from the log its check must not match', () => {
    const byName = new Map(
      (checked.view?.stages ?? []).map((stage) => [stage.name, stage]),
    );

    expect(byName.get('pre-check')?.outputs).toEqual({
      status: 'verification/pre-check-status.txt',
      checklist: 'verification/pre-check.md',
    });
    for (const stage of ['build', 'tests', 'lint']) {
      expect(byName.get(stage)?.outputs).toEqual({
        status: `verification/${stage}-status.txt`,
        log: `verification/${stage}.md`,
      });
    }
    expect(byName.get('manual')?.outputs).toEqual({
      report: 'verification/manual.md',
    });
    expect(byName.get('evidence')?.outputs).toEqual({
      report: 'verification-evidence.md',
    });

    // The logs carry the commands and counts. `{lint.status}` is read only
    // to tell a skipped lint from a failed one.
    const evidence = byName.get('evidence')?.prompt ?? '';
    for (const log of ['build', 'tests', 'lint']) {
      expect(evidence).toContain(`{${log}.log}`);
    }
    expect(evidence).toContain('{manual.report}');
    expect(evidence).toContain('{run.output_file}');
  });
});
