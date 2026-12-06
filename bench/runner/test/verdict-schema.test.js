// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench/docs/verdict-schema.json against stored outputs, and its verdict words against the code that emits them.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const BENCH = path.join(__dirname, '..', '..');
const SCHEMA = JSON.parse(fs.readFileSync(path.join(BENCH, 'docs', 'verdict-schema.json'), 'utf8'));
const GOLDEN = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'regression', 'reports.golden.json'), 'utf8'));
const { buildThreeArm } = require('../../report/three-arm.js');

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
const isType = (v, t) => typeOf(v) === t || (t === 'number' && typeOf(v) === 'integer');

/** Resolves a local "#/$defs/name" reference. */
function deref(ref) {
  const m = /^#\/\$defs\/(\w+)$/.exec(ref);
  if (!m || !SCHEMA.$defs[m[1]]) throw new Error(`unresolved $ref ${ref}`);
  return SCHEMA.$defs[m[1]];
}

/**
 * Error paths of `value` against `schema`, empty when it is valid. Covers only the keywords the schema uses: type,
 * enum, required, properties, additionalProperties (schema form), items, $ref and oneOf.
 */
function validate(schema, value, at = '$') {
  if (schema.$ref) return validate(deref(schema.$ref), value, at);
  const errs = [];
  if (schema.type) {
    const types = [].concat(schema.type);
    if (!types.some((t) => isType(value, t))) return [`${at}: ${typeOf(value)} is not ${types.join('|')}`];
  }
  if (schema.enum && !schema.enum.some((e) => e === value)) errs.push(`${at}: ${JSON.stringify(value)} not in enum`);
  if (schema.oneOf) {
    const hits = schema.oneOf.filter((s) => validate(s, value, at).length === 0).length;
    if (hits !== 1) errs.push(`${at}: matches ${hits} of oneOf, needs exactly 1`);
  }
  if (typeOf(value) === 'object') {
    for (const k of schema.required ?? []) if (!(k in value)) errs.push(`${at}.${k}: required`);
    for (const [k, v] of Object.entries(value)) {
      if (schema.properties?.[k]) errs.push(...validate(schema.properties[k], v, `${at}.${k}`));
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') errs.push(...validate(schema.additionalProperties, v, `${at}.${k}`));
    }
  }
  if (typeOf(value) === 'array' && schema.items) value.forEach((v, i) => errs.push(...validate(schema.items, v, `${at}[${i}]`)));
  return errs;
}

/** Every enum in the schema, as [path, values]. */
function enumsOf(node, at = '$') {
  if (!node || typeof node !== 'object') return [];
  const own = Array.isArray(node.enum) ? [[at, node.enum]] : [];
  return own.concat(Object.entries(node).flatMap(([k, v]) => (k === 'enum' ? [] : enumsOf(v, `${at}.${k}`))));
}

/** Every property schema in the schema, as [path, schema]. */
function propertiesOf(node, at = '$') {
  if (!node || typeof node !== 'object') return [];
  const own = node.properties ? Object.entries(node.properties).map(([k, v]) => [`${at}.${k}`, v]) : [];
  return own.concat(Object.entries(node).flatMap(([k, v]) => propertiesOf(v, `${at}.${k}`)));
}

test('the stored report.json goldens (Kiro and opencode) match exactly one output of the schema, the report', () => {
  for (const h of ['kiro', 'oc']) {
    const report = GOLDEN[h].json;
    assert.deepEqual(validate(SCHEMA.$defs.report, report), [], h);
    assert.deepEqual(validate(SCHEMA, report), [], h);
  }
});

test('the schema refuses a report with a required verdict field missing or a wrong type', () => {
  const report = structuredClone(GOLDEN.kiro.json);
  delete report.arms.vanilla.overall.lowReplicates;
  report.costUnit = 'euros';
  const errs = validate(SCHEMA.$defs.report, report);
  assert.ok(errs.some((e) => e.endsWith('lowReplicates: required')), errs.join('\n'));
  assert.ok(errs.some((e) => e.startsWith('$.costUnit')), errs.join('\n'));
});

test('a three-arm statistic built by the bench code matches the schema, and too few tasks read unsettled', () => {
  const rows = [];
  for (const task of ['t1', 't2', 't3']) for (const arm of ['vanilla', 'konductor', 'konductor-noskills']) for (const q of [60, 70]) rows.push({ arm, task, quality: q });
  const t = buildThreeArm({ rows, taskIds: ['t1', 't2', 't3'], split: () => 'HELD-OUT', opts: { draws: 200 } });
  assert.deepEqual(validate(SCHEMA.$defs.threeArmStatistic, t), []);
  assert.deepEqual(validate(SCHEMA, t), []);
  assert.ok(t.pairs.every((p) => p.dev.verdict === 'unsettled'));
});

test('NO DATA and unsettled are first-class enum values', () => {
  const all = enumsOf(SCHEMA).flatMap(([, v]) => v);
  assert.ok(all.includes('NO DATA'));
  assert.ok(all.includes('unsettled'));
  assert.ok(all.includes('NOT ENOUGH EVIDENCE'));
});

// Each verdict enum and the source file that emits its words.
const EMITTERS = {
  'platformArm.properties.verdict': 'report/verdict.js',
  'platformArm.properties.diligence.properties.rating': 'report/diligence.js',
  'orchestratorPass.properties.cells.items.properties.arms.items.properties.call': 'report/orchpass.js',
  'plantArm.properties.verdicts.additionalProperties.properties.verdict': 'report/plant.js',
  'plantReport.properties.header.properties.status': 'report/plant.js',
  'plantReport.properties.header.properties.label': 'report/plant.js',
  'kpBlock.properties.label': 'cap/labels.js',
  'kpBlock.properties.verdict': 'cap/labels.js',
  'keepPruneRecord.properties.wholeSkill.properties.status': 'cap/kprecord.js',
  'keepPruneRecord.properties.schema': 'cap/kprecord.js',
  'threeArmRow.properties.verdict': 'scenarios/protocol.js',
};

test('every verdict word in the schema appears in the code that emits it', () => {
  const pick = (p) => p.split('.').reduce((n, k) => n[k], SCHEMA.$defs);
  const missing = [];
  for (const [p, file] of Object.entries(EMITTERS)) {
    const src = fs.readFileSync(path.join(BENCH, file), 'utf8');
    for (const v of pick(p).enum.filter((x) => x !== null)) {
      const word = v === 'keep-prune-record/2' ? 'keep-prune-record' : v;
      if (!src.includes(`'${word}'`) && !src.includes(`"${word}"`)) missing.push(`${p}: ${v} not in ${file}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('every property in the schema has a description', () => {
  const bare = propertiesOf(SCHEMA).filter(([, s]) => !s.description).map(([p]) => p);
  assert.deepEqual(bare, []);
  for (const key of ['$id', 'title', 'description']) assert.ok(SCHEMA[key], key);
});
