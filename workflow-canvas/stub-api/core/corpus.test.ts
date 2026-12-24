// SPDX-License-Identifier: Apache-2.0
/**
 * The shared conformance corpus: every `.yml` in `api/corpus/` is checked, and
 * the result must equal the `.json` next to it. The Rust loader's tests read
 * the same folder, so a difference between the two loaders on a case fails
 * one of the two suites. A case where they differ on purpose is listed in
 * `KNOWN_DIVERGENCES` in the Rust test, with the stub's answer in
 * `<case>.json` and the Rust loader's answer in `<case>.rust.json`. The
 * message of a diagnostic is prose, and each loader words it its own way, so
 * it is left out of the comparison.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkWorkflowText } from './validator.ts';

const DIR = fileURLToPath(new URL('../../api/corpus/', import.meta.url));
// The paths that both path rules are held to. It is test data, not a case.
const NOT_A_CASE = 'path-vectors.json';
const files = readdirSync(DIR).filter((file) => file !== NOT_A_CASE);

function stems(suffix: string, notSuffix?: string): string[] {
  return files
    .filter(
      (file) =>
        file.endsWith(suffix) && (!notSuffix || !file.endsWith(notSuffix)),
    )
    .map((file) => file.slice(0, -suffix.length))
    .sort();
}

const cases = stems('.yml');

function comparable(result: ReturnType<typeof checkWorkflowText>) {
  return {
    errors: result.errors,
    warnings: result.warnings,
    infos: result.infos,
    summary: result.summary,
    view: result.view,
    diagnostics: result.diagnostics.map((d) => {
      const rest: Record<string, unknown> = { ...d };
      delete rest.message;
      return rest;
    }),
  };
}

describe('the shared corpus', () => {
  it('has cases', () => {
    expect(cases.length).toBeGreaterThan(50);
  });

  it('has a .json for each .yml and no other .json', () => {
    expect(stems('.json', '.rust.json')).toEqual(cases);
  });

  it.each(cases)('gives the expected result for %s', (name) => {
    const text = readFileSync(`${DIR}${name}.yml`, 'utf8');
    const expected = JSON.parse(readFileSync(`${DIR}${name}.json`, 'utf8'));
    expect(comparable(checkWorkflowText(text, name))).toEqual(expected);
  });
});

// The loop cases, in a folder of their own, which the Rust loader checks too.
const LOOP_DIR = fileURLToPath(
  new URL('../../api/corpus-loops/', import.meta.url),
);
const loopCases = readdirSync(LOOP_DIR)
  .filter((file) => file.endsWith('.yml'))
  .map((file) => file.slice(0, -'.yml'.length))
  .sort();

describe('the loop corpus at slice 4', () => {
  it('has a .json for each .yml and no other .json', () => {
    const json = readdirSync(LOOP_DIR)
      .filter((file) => file.endsWith('.json'))
      .map((file) => file.slice(0, -'.json'.length))
      .sort();
    expect(loopCases.length).toBeGreaterThan(0);
    expect(json).toEqual(loopCases);
  });

  it.each(loopCases)('gives the expected result for %s', (name) => {
    const text = readFileSync(`${LOOP_DIR}${name}.yml`, 'utf8');
    const expected = JSON.parse(
      readFileSync(`${LOOP_DIR}${name}.json`, 'utf8'),
    );
    expect(comparable(checkWorkflowText(text, name, '4'))).toEqual(expected);
  });
});

// The gate cases, which the Rust loader checks when it is built with the gate keys. The stub reads them as a build of
// slice 5.
const GATE_DIR = fileURLToPath(
  new URL('../../api/corpus-gates/', import.meta.url),
);
const gateCases = readdirSync(GATE_DIR)
  .filter((file) => file.endsWith('.yml'))
  .map((file) => file.slice(0, -'.yml'.length))
  .sort();

describe('the gate corpus at slice 5', () => {
  it('has a .json for each .yml and no other .json', () => {
    const json = readdirSync(GATE_DIR)
      .filter((file) => file.endsWith('.json'))
      .map((file) => file.slice(0, -'.json'.length))
      .sort();
    expect(gateCases.length).toBeGreaterThan(0);
    expect(json).toEqual(gateCases);
  });

  it.each(gateCases)('gives the expected result for %s', (name) => {
    const text = readFileSync(`${GATE_DIR}${name}.yml`, 'utf8');
    const expected = JSON.parse(
      readFileSync(`${GATE_DIR}${name}.json`, 'utf8'),
    );
    expect(comparable(checkWorkflowText(text, name, '5'))).toEqual(expected);
  });

  it('is not read by a build of slice 4, which names the gate keys', () => {
    const text = readFileSync(`${GATE_DIR}gate-valid.yml`, 'utf8');
    const result = checkWorkflowText(text, 'gate-valid', '4');
    expect(result.diagnostics.map((d) => d.code)).toContain(
      'NOT_SUPPORTED_BY_THIS_BUILD',
    );
  });
});
