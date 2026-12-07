// SPDX-License-Identifier: Apache-2.0
'use strict';

// A small validator for bench/docs/verdict-schema.json, shared by the tests that check a stored output (verdict-schema.test.js)
// and the tests that check what a command prints with --json (json-mode tests). It reads only the keywords the schema
// uses: type, enum, required, properties, additionalProperties (as a schema), items, $ref and oneOf.

const fs = require('node:fs');
const path = require('node:path');

const SCHEMA = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'docs', 'verdict-schema.json'), 'utf8'));

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
const isType = (v, t) => typeOf(v) === t || (t === 'number' && typeOf(v) === 'integer');

/** Resolves a local "#/$defs/name" reference. */
function deref(ref) {
  const m = /^#\/\$defs\/(\w+)$/.exec(ref);
  if (!m || !SCHEMA.$defs[m[1]]) throw new Error(`unresolved $ref ${ref}`);
  return SCHEMA.$defs[m[1]];
}

/** Error paths of `value` against `schema`, empty when it is valid. */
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

/**
 * What a command printed with --json: exactly one JSON object on stdout and nothing else, valid against the whole schema
 * (one `oneOf` entry). Returns the parsed object; throws with the reason when stdout is not that.
 */
function parseJsonOutput(stdout) {
  let obj;
  try { obj = JSON.parse(stdout); } catch (e) { throw new Error(`stdout is not one JSON document: ${e.message}; starts with ${JSON.stringify(stdout.slice(0, 80))}`); }
  if (typeOf(obj) !== 'object') throw new Error(`stdout is ${typeOf(obj)}, not one object`);
  const errs = validate(SCHEMA, obj);
  if (errs.length) throw new Error(`stdout does not match verdict-schema.json: ${errs.slice(0, 5).join('; ')}`);
  return obj;
}

module.exports = { SCHEMA, validate, typeOf, parseJsonOutput };
