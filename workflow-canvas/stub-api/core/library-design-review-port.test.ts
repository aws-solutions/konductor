// SPDX-License-Identifier: Apache-2.0
/**
 * The shipped principal engineer design review workflow has two copies: the
 * file the engine builds into its binary, and the text this stub embeds. They
 * must be the same bytes, and both must pass the check the contract describes.
 */
// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MAX_TEXT_BYTES } from './contract.ts';
import { findLibrary, SHIPPED_LIBRARY } from './library.ts';
import { PRINCIPAL_ENGINEER_DESIGN_REVIEW_TEXT } from './library-principal-engineer-design-review.ts';
import { checkWorkflowText } from './validator.ts';

const NAME = 'k-principal-engineer-design-review';
const PORT_FILE = fileURLToPath(
  new URL(`../../../workflow-engine/library/${NAME}.yml`, import.meta.url),
);
const fileText = readFileSync(PORT_FILE, 'utf8');
const checked = checkWorkflowText(PRINCIPAL_ENGINEER_DESIGN_REVIEW_TEXT, NAME);
const byName = new Map(
  (checked.view?.stages ?? []).map((stage) => [stage.name, stage]),
);
const ROUNDS = ['round-1', 'round-2', 'round-3', 'round-4', 'round-5'];
const ROUND_FIRST_LINE =
  'NR == 1 { ok = /^Round status: (ran, quality passed|escalated|skipped [(].+[)])$/ } END { exit !ok }';

describe('the shipped principal engineer design review workflow', () => {
  it('is the text of the file the engine ships, byte for byte', () => {
    expect(PRINCIPAL_ENGINEER_DESIGN_REVIEW_TEXT).toBe(fileText);
    expect(findLibrary(`library/${NAME}`, SHIPPED_LIBRARY)?.text).toBe(
      fileText,
    );
  });

  it('passes the check within the text limit and with no name key', () => {
    expect(checked.diagnostics).toEqual([]);
    expect(checked.view?.name).toBe(NAME);
    expect(PRINCIPAL_ENGINEER_DESIGN_REVIEW_TEXT).not.toMatch(/^name:/m);
    expect(
      new TextEncoder().encode(PRINCIPAL_ENGINEER_DESIGN_REVIEW_TEXT).length,
    ).toBeLessThanOrEqual(MAX_TEXT_BYTES);
  });

  it('takes the document as a required path and copies the report', () => {
    const params = checked.view?.params ?? {};
    expect(Object.keys(params)).toEqual(['goal', 'doc_input', 'output_file']);
    expect(params['doc_input']?.required).toBe(true);
    expect(params['output_file']?.default).toBeUndefined();
    for (const stage of ['load', 'output']) {
      expect(byName.get(stage)?.prompt).toContain(
        'Where the brackets are empty, the copy path is `<doc-name>-principal-engineer-review.md` in the same folder as {run.doc_input}',
      );
    }
  });

  it('runs one stage per step, and one per round of the loop', () => {
    expect(checked.view?.stages.map((stage) => stage.name)).toEqual([
      'load',
      'quality-gate',
      'principles',
      ...ROUNDS,
      'output',
    ]);
    for (const stage of checked.view?.stages ?? []) {
      expect(stage.agent).toBe('k-architect');
    }
  });

  it('halts on a missing document, low quality, or a round that fails', () => {
    const accept = checked.view?.intent.accept ?? [];
    const runOf = (id: string) =>
      accept.find((check) => check.id === id && 'run' in check);
    expect(runOf('document-found')).toEqual({
      id: 'document-found',
      run: [
        'grep',
        '-q',
        '-E',
        '^document: found$',
        'pe-review/load-status.txt',
      ],
    });
    expect(runOf('quality-passed')).toEqual({
      id: 'quality-passed',
      run: [
        'grep',
        '-q',
        '-E',
        '^quality: passed$',
        'pe-review/quality-status.txt',
      ],
    });
    for (const [index, round] of ROUNDS.entries()) {
      const id = `${round}-done`;
      const status = `pe-review/${round}.md`;
      expect(runOf(id)).toEqual({
        id,
        run: ['awk', ROUND_FIRST_LINE, status],
      });
      expect(byName.get(round)?.done_when).toEqual([id]);
      expect(byName.get(round)?.outputs?.['status']).toBe(status);
      if (index > 0) {
        expect(Object.keys(byName.get(round)?.outputs ?? {})).toEqual([
          'status',
        ]);
      }
    }
  });

  it('corrects a working copy that round 1 makes, never the input', () => {
    expect(byName.get('load')?.outputs).toEqual({
      status: 'pe-review/load-status.txt',
      inventory: 'pe-review/document.md',
    });
    expect(byName.get('round-1')?.outputs).toEqual({
      status: 'pe-review/round-1.md',
      copy: 'pe-review/revised-doc.md',
    });
    expect(byName.get('round-1')?.prompt).toContain(
      'Copy {run.doc_input} to {round-1.copy}, byte for byte',
    );
    for (const stage of [...ROUNDS, 'output']) {
      expect(byName.get(stage)?.prompt?.toLowerCase()).toContain(
        'never edit {run.doc_input}',
      );
    }
  });

  it('escalates from round 2 on, before any correction', () => {
    expect(byName.get('round-1')?.prompt).not.toContain(
      '`Round status: escalated`',
    );
    for (const round of ROUNDS.slice(1)) {
      const prompt = byName.get(round)?.prompt ?? '';
      const lower = prompt.toLowerCase();
      expect(prompt).toContain('`Round status: skipped (exit condition met');
      expect(prompt).toContain(
        'the loop has met its exit condition: write only the line',
      );
      expect(lower.indexOf('`round status: escalated`')).toBeGreaterThan(-1);
      expect(lower.indexOf('`round status: escalated`')).toBeLessThan(
        lower.indexOf('apply the corrections'),
      );
    }
    for (const round of ROUNDS.slice(2)) {
      expect(byName.get(round)?.prompt).toContain(
        'Where its first line is `Round status: escalated` or starts `Round status: skipped`',
      );
    }
  });

  it('re-checks quality every round, single-voice', () => {
    for (const round of ROUNDS) {
      const prompt = byName.get(round)?.prompt ?? '';
      expect(prompt).toContain('`design-quality-check`');
      expect(prompt).toContain('`Round status: ran, quality below 3`');
      expect(prompt).toContain('do not convene the deliberation panel');
    }
  });

  it('writes the report to the path its check names', () => {
    expect(byName.get('output')?.outputs).toEqual({
      report: 'pe-review/principal-engineer-review.md',
    });
    expect(byName.get('output')?.done_when).toEqual(['report-written']);
    expect(byName.get('output')?.prompt).toContain('{run.output_file}');
    expect(byName.get('output')?.prompt).toContain(
      '`FUNDAMENTAL REDESIGN REQUIRED` where a round is `Round status: escalated`',
    );
  });
});
