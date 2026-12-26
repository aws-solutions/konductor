// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
/**
 * Checks openapi.yaml as a contract: its shape, its error codes, how it may
 * grow, and that every example matches its schema and the other examples.
 */
import SwaggerParser from '@apidevtools/swagger-parser';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { isMap, isSeq, LineCounter, parse, parseDocument } from 'yaml';

// The subset of an OpenAPI document that these checks read, after $ref
// pointers have been replaced by the objects they point to.
type Schema = Record<string, unknown>;
interface ExampleObject {
  value?: unknown;
}
interface Example {
  example?: unknown;
  examples?: Record<string, ExampleObject>;
}
interface MediaType extends Example {
  schema?: Schema;
}
interface Response {
  headers?: Record<string, unknown>;
  content?: Record<string, MediaType>;
}
interface Parameter extends Example {
  name: string;
  schema?: Schema;
}
interface Operation {
  operationId?: string;
  summary?: string;
  description?: string;
  parameters?: Parameter[];
  requestBody?: Response;
  responses?: Record<string, Response>;
}
interface Spec {
  openapi: string;
  info: { description: string };
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
}

interface Body {
  label: string;
  status?: string;
  media: MediaType;
}
interface Case {
  label: string;
  status?: string;
  schema: Schema;
  value: unknown;
}

const SPEC_FILE = fileURLToPath(new URL('./openapi.yaml', import.meta.url));
const HTTP_METHODS = ['get', 'put', 'post', 'patch', 'delete'];
const VERSION_HEADER = 'X-Konductor-Api';

/** The capabilities that name a feature of an operation, not an operation. */
const FEATURES = ['startLibraryRun', 'stageOutputIteration'];

// A client picks what to call by these ids, so renaming one breaks it.
const STABLE_OPERATION_IDS = [
  'createSession',
  'getWorkflow',
  'saveWorkflow',
  'checkWorkflow',
  'startRun',
  'getRun',
  'listAgents',
  'getRunEvents',
  'getRunWorkflow',
  'getStageOutput',
  'stopRun',
  'resumeRun',
  'listRuns',
  'listLibrary',
  'getLibraryWorkflow',
  'copyLibraryWorkflow',
  'createWorkflow',
  'listWorkflows',
  'openWorkflow',
  'answerStage',
];

// This version has these operations and no others.
const OPERATIONS = [
  'POST /api/session createSession',
  'GET /api/workflow getWorkflow',
  'PUT /api/workflow saveWorkflow',
  'POST /api/workflow/open openWorkflow',
  'GET /api/workflows listWorkflows',
  'POST /api/workflows createWorkflow',
  'GET /api/library listLibrary',
  'GET /api/library/{name} getLibraryWorkflow',
  'POST /api/library/{name}/copy copyLibraryWorkflow',
  'GET /api/agents listAgents',
  'POST /api/validate checkWorkflow',
  'POST /api/run startRun',
  'GET /api/runs listRuns',
  'GET /api/runs/{id} getRun',
  'GET /api/runs/{id}/events getRunEvents',
  'GET /api/runs/{id}/workflow getRunWorkflow',
  'POST /api/runs/{id}/stop stopRun',
  'POST /api/runs/{id}/resume resumeRun',
  'POST /api/runs/{id}/stages/{stage}/input sendStageInput',
  'POST /api/runs/{id}/stages/{stage}/answer answerStage',
  'GET /api/runs/{id}/stages/{stage}/output getStageOutput',
];

// Each error status and the codes that may come with it.
const ERROR_CODES_BY_STATUS: Record<string, string[]> = {
  '400': ['bad_request', 'bad_name', 'bad_hash', 'input_command'],
  '401': ['unauthorized', 'invalid_code'],
  '403': [
    'forbidden_host',
    'forbidden_origin',
    'read_only_workflow',
    'not_this_server',
  ],
  '404': ['not_found', 'workflow_not_kept', 'no_output'],
  '405': ['method_not_allowed'],
  '409': [
    'conflict',
    'already_running',
    'not_running',
    'cannot_resume',
    'input_off',
    'stage_ending',
    'input_limit',
    'not_waiting',
    'gate_unverified',
    'harness_unavailable',
    'trust_required',
    'trust_pending',
    'trust_declined',
    'no_project',
    'no_workflow_open',
  ],
  '413': ['too_large'],
  '422': ['invalid_workflow', 'bad_params', 'not_available', 'bad_answer'],
  '500': ['io_error'],
};

// The statuses of a run's stages, in run order, that each run status allows.
// P passed, R running, N pending (not started), B blocked.
const STAGE_SEQUENCE_BY_RUN_STATUS: Record<string, RegExp> = {
  running: /^P*R?N*$/,
  waiting: /^P*WN*$/,
  passed: /^P+$/,
  halted: /^P*BN*$/,
};
const STAGE_LETTER: Record<string, string> = {
  passed: 'P',
  running: 'R',
  waiting: 'W',
  pending: 'N',
  blocked: 'B',
};

const ajv = addFormats(new Ajv2020({ strict: true, allowUnionTypes: true }));

/** Compiles with strict JSON Schema 2020-12 so a loose schema fails loudly. */
function valueMatchesSchema(schema: Schema, value: unknown): boolean {
  return ajv.compile(schema)(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

// Every object inside a document, each once, so that a shared schema is read
// once and a cycle ends.
function collectObjects(root: unknown, seen = new Set<object>()): Schema[] {
  if (typeof root !== 'object' || root === null || seen.has(root)) return [];
  seen.add(root);
  const children = Object.values(root).flatMap((child) =>
    collectObjects(child, seen),
  );
  return isRecord(root) ? [root, ...children] : children;
}

function listOperations(spec: Spec) {
  return Object.entries(spec.paths).flatMap(([path, item]) =>
    HTTP_METHODS.filter((method) => item[method]).map((method) => ({
      method: method.toUpperCase(),
      path,
      operation: item[method] as Operation,
    })),
  );
}

function exampleValues(source: Example): unknown[] {
  const named = Object.values(source.examples ?? {}).map((e) => e.value);
  return source.example === undefined ? named : [source.example, ...named];
}

function casesOf(
  label: string,
  schema: Schema | undefined,
  source: Example,
  status?: string,
): Case[] {
  return exampleValues(source).map((value, index) => ({
    label: `${label} example ${index + 1}`,
    status,
    schema: schema ?? {},
    value,
  }));
}

function bodiesOf(
  response: Response | undefined,
  label: string,
  status?: string,
) {
  return Object.entries(response?.content ?? {}).map(([type, media]): Body => ({
    label: `${label} ${type}`,
    status,
    media,
  }));
}

function listRequestBodies(spec: Spec): Body[] {
  return listOperations(spec).flatMap(({ method, path, operation }) =>
    bodiesOf(operation.requestBody, `${method} ${path} request`),
  );
}

function listResponses(spec: Spec) {
  return listOperations(spec).flatMap(({ method, path, operation }) =>
    Object.entries(operation.responses ?? {}).map(([status, response]) => ({
      label: `${method} ${path} ${status}`,
      status,
      response,
    })),
  );
}

function listResponseBodies(spec: Spec): Body[] {
  return listResponses(spec).flatMap(({ label, status, response }) =>
    bodiesOf(response, label, status),
  );
}

/** Every example in the spec paired with the schema it must satisfy. */
function listCases(spec: Spec): Case[] {
  const parameters = listOperations(spec).flatMap(
    ({ method, path, operation }) =>
      (operation.parameters ?? []).flatMap((p) =>
        casesOf(`${method} ${path} parameter ${p.name}`, p.schema, p),
      ),
  );
  const bodies = [
    ...listRequestBodies(spec),
    ...listResponseBodies(spec),
  ].flatMap(({ label, status, media }) =>
    casesOf(label, media.schema, media, status),
  );
  const inSchemas = collectObjects(spec.components.schemas)
    .filter((node) => Array.isArray(node['examples']))
    .flatMap((node) =>
      (node['examples'] as unknown[]).map((value, index) => ({
        label: `schema example ${index + 1} of ${JSON.stringify(node['description'] ?? node['pattern'])}`,
        schema: node,
        value,
      })),
    );
  return [...parameters, ...bodies, ...inSchemas];
}

function valuesFor(cases: Case[], schema: Schema): Record<string, unknown>[] {
  return cases
    .filter((c) => c.schema === schema && isRecord(c.value))
    .map((c) => c.value as Record<string, unknown>);
}

function countBySeverity(
  diagnostics: Record<string, unknown>[],
  severity: string,
) {
  return diagnostics.filter((d) => d['severity'] === severity).length;
}

// What a check answer promises about its own fields. Returns the broken promises.
function checkResponseProblems(answer: Record<string, unknown>): string[] {
  const diagnostics = answer['diagnostics'] as Record<string, unknown>[];
  const view = answer['view'] as { stages: unknown[] } | null;
  const summary = answer['summary'] as {
    valid: boolean;
    counts: { stages: number };
  };
  const errors = countBySeverity(diagnostics, 'error');
  const problems: string[] = [];
  if (answer['errors'] !== errors) problems.push('errors');
  if (answer['warnings'] !== countBySeverity(diagnostics, 'warning')) {
    problems.push('warnings');
  }
  if (answer['infos'] !== countBySeverity(diagnostics, 'info')) {
    problems.push('infos');
  }
  if (summary.valid !== (errors === 0)) problems.push('summary.valid');
  if ((view === null) !== errors > 0) problems.push('view');
  if (summary.counts.stages !== (view?.stages.length ?? 0)) {
    problems.push('summary.counts.stages');
  }
  return problems;
}

// A range has no width only where the contract says so: the place a YAML
// parser stopped, and a text that is empty.
function mayHaveNoWidth(d: Record<string, unknown>): boolean {
  return d['code'] === 'YAML_SYNTAX' || d['path'] === '';
}

function diagnosticRangeProblems(diagnostics: Record<string, unknown>[]) {
  return diagnostics
    .filter((d) => {
      const start = [d['line'], d['column']] as number[];
      const end = [d['end_line'], d['end_column']] as number[];
      const before =
        end[0]! < start[0]! || (end[0] === start[0] && end[1]! < start[1]!);
      const empty = end[0] === start[0] && end[1] === start[1];
      return before || (empty && !mayHaveNoWidth(d));
    })
    .map((d) => String(d['path']));
}

// The text between two positions, which count from 1.
function textBetween(text: string, d: Record<string, unknown>): string {
  const lines = text.split('\n');
  const offset = (line: number, column: number) =>
    lines.slice(0, line - 1).reduce((sum, l) => sum + l.length + 1, 0) +
    column -
    1;
  return text.slice(
    offset(d['line'] as number, d['column'] as number),
    offset(d['end_line'] as number, d['end_column'] as number),
  );
}

// The line numbers, from 1, of the lines of a text that start with a prefix.
function linesStartingWith(text: string, prefix: string): number[] {
  return text
    .split('\n')
    .flatMap((line, index) => (line.startsWith(prefix) ? [index + 1] : []));
}

// The codes whose position is the name that their message quotes. The others
// point at a whole mapping or at a value, which the message does not repeat.
const POINTS_AT_NAME = new Set([
  'UNKNOWN_KEY',
  'DUPLICATE_KEY',
  'DUPLICATE_STAGE',
  'NOT_SUPPORTED_BY_THIS_BUILD',
]);

// The name quoted in a diagnostic message, such as `owner`.
function quotedIn(message: string): string | undefined {
  return /`([^`]+)`/.exec(message)?.[1];
}

// The stage names and the intent of a workflow text in the form the examples
// use, which has one stage per `- name:` line.
function readExampleText(text: string) {
  return {
    outcome: /^intent:\n {2}outcome: (.*)$/m.exec(text)?.[1],
    stages: [...text.matchAll(/^\s*- name: (\S+)$/gm)].map((m) => m[1]),
  };
}

function viewAgreesWithText(view: unknown, text: string): boolean {
  const { intent, stages } = view as {
    intent: { outcome: string };
    stages: { name: string }[];
  };
  const read = readExampleText(text);
  return (
    read.outcome === intent.outcome &&
    JSON.stringify(read.stages) ===
      JSON.stringify(stages.map((stage) => stage.name))
  );
}

// The kind and the lines of each stage of a text, worked out with the yaml
// package and not the stub, so the examples are checked against a second reader.
function stagePlacesOf(text: string) {
  const counter = new LineCounter();
  const doc = parseDocument(text, { version: '1.2', lineCounter: counter });
  const stages = isMap(doc.contents) ? doc.contents.get('stages') : undefined;
  if (!isSeq(stages)) return [];
  return stages.items.map((item) => {
    const { range } = item as { range: readonly [number, number, number] };
    const [start, end] = range;
    const last = text.slice(start, end).trimEnd().length + start - 1;
    return {
      kind: isMap(item) && item.has('agent') ? 'agent' : undefined,
      range: {
        line: counter.linePos(start).line,
        end_line: counter.linePos(last).line,
      },
    };
  });
}

// An example answer and the workflow text it is an answer about.
interface TextAndAnswer {
  label: string;
  text: string;
  answer: Record<string, unknown>;
}

// Every diagnostic of the answers, with the text it is about.
function diagnosticsOf(pairs: TextAndAnswer[]) {
  return pairs.flatMap(({ label, text, answer }) =>
    (answer['diagnostics'] as Record<string, unknown>[]).map((d) => ({
      label: `${label}: ${String(d['message'])}`,
      text,
      d,
    })),
  );
}

function jsonBodyOf(spec: Spec, route: string, status?: string): MediaType {
  const [method, path] = route.split(' ') as [string, string];
  const operation = spec.paths[path]?.[method.toLowerCase()];
  const holder =
    status === undefined
      ? operation?.requestBody
      : operation?.responses?.[status];
  const media = holder?.content?.['application/json'];
  if (!media) throw new Error(`No JSON body for ${route} ${status ?? ''}`);
  return media;
}

function namedExample(media: MediaType, name: string) {
  const value = media.examples?.[name]?.value;
  if (!isRecord(value)) throw new Error(`No example named ${name}`);
  return value;
}

/**
 * Each answer example next to the text it answers: a check with the request
 * of its name, a load with its own text, and a save with the request it follows.
 */
function listTextsAndAnswers(spec: Spec): TextAndAnswer[] {
  const checkRequest = jsonBodyOf(spec, 'POST /api/validate');
  const checkAnswer = jsonBodyOf(spec, 'POST /api/validate', '200');
  const saveRequest = jsonBodyOf(spec, 'PUT /api/workflow');
  const loaded = jsonBodyOf(spec, 'GET /api/workflow', '200');
  const textOf = (media: MediaType, name: string) =>
    namedExample(media, name)['text'] as string;

  const checks = Object.keys(checkAnswer.examples ?? {}).map((name) => ({
    label: `check ${name}`,
    text: textOf(checkRequest, name),
    answer: namedExample(checkAnswer, name),
  }));
  // A root that has no file yet has no text, which reads as an empty one.
  const loads = Object.keys(loaded.examples ?? {}).map((name) => {
    const answer = namedExample(loaded, name);
    return {
      label: `load ${name}`,
      text: (answer['text'] as string | null) ?? '',
      answer,
    };
  });
  const saved = {
    label: 'save update',
    text: textOf(saveRequest, 'update'),
    answer: jsonBodyOf(spec, 'PUT /api/workflow', '200').example as Record<
      string,
      unknown
    >,
  };
  const refused = {
    label: 'save unknownKey',
    text: textOf(saveRequest, 'unknownKey'),
    answer: namedExample(
      jsonBodyOf(spec, 'PUT /api/workflow', '422'),
      'invalid',
    ),
  };
  const library = jsonBodyOf(spec, 'GET /api/library/{name}', '200')
    .example as Record<string, unknown>;
  const copied = jsonBodyOf(spec, 'POST /api/library/{name}/copy', '200')
    .example as Record<string, unknown>;
  const created = jsonBodyOf(spec, 'POST /api/workflows', '200')
    .example as Record<string, unknown>;
  const opened = jsonBodyOf(spec, 'POST /api/workflow/open', '200')
    .example as Record<string, unknown>;
  return [
    ...checks,
    ...loads,
    saved,
    refused,
    {
      label: 'library entry',
      text: library['text'] as string,
      answer: library,
    },
    { label: 'library copy', text: copied['text'] as string, answer: copied },
    {
      label: 'created workflow',
      text: created['text'] as string,
      answer: created,
    },
    {
      label: 'opened workflow',
      text: opened['text'] as string,
      answer: opened,
    },
  ];
}

// What a run promises about its own fields. Returns the broken promises.
function runProblems(run: Record<string, unknown>): string[] {
  const order = run['order'] as string[];
  const stages = run['stages'] as Record<
    string,
    { status: string; reason?: string }
  >;
  const letters = order.map((name) => STAGE_LETTER[stages[name]?.status ?? '']);
  const allowed = STAGE_SEQUENCE_BY_RUN_STATUS[run['status'] as string];
  const problems: string[] = [];
  if (
    JSON.stringify([...order].sort()) !==
    JSON.stringify(Object.keys(stages).sort())
  ) {
    problems.push('order');
  }
  if (new Set(order).size !== order.length) problems.push('order repeats');
  if (!allowed?.test(letters.join(''))) problems.push('stage statuses');
  // Only a blocked stage has a reason, and it has one.
  const reasoned = Object.values(stages).every(
    (stage) => (stage.status === 'blocked') === (stage.reason !== undefined),
  );
  if (!reasoned) problems.push('reason');
  return problems;
}

describe('workflow canvas API contract', () => {
  let spec: Spec;
  let cases: Case[];

  beforeAll(async () => {
    // validate() checks the file against the OpenAPI schema, resolves every
    // $ref and fails on one that cannot be resolved.
    spec = (await SwaggerParser.validate(SPEC_FILE)) as unknown as Spec;
    cases = listCases(spec);
  });

  describe('shape', () => {
    it('is an OpenAPI 3.1 document', () => {
      expect(spec.openapi).toMatch(/^3\.1\./);
    });

    it('has the operations of this version and no others', () => {
      const found = listOperations(spec).map(
        ({ method, path, operation }) =>
          `${method} ${path} ${operation.operationId}`,
      );
      expect(found).toEqual(OPERATIONS);
    });

    it('gives every operation a 500, except the two that read no run store', () => {
      const none = ['createSession', 'listWorkflows'];
      for (const { method, path, operation } of listOperations(spec)) {
        const has = Object.keys(operation.responses ?? {}).includes('500');
        expect(has, `${method} ${path}`).toBe(
          !none.includes(operation.operationId ?? ''),
        );
      }
    });

    it('gives every operation an operationId and a summary', () => {
      for (const { method, path, operation } of listOperations(spec)) {
        expect(operation.operationId, `${method} ${path}`).toBeTruthy();
        expect(operation.summary, `${method} ${path}`).toBeTruthy();
      }
    });

    it('gives every request and response body an example', () => {
      const bodies = [...listRequestBodies(spec), ...listResponseBodies(spec)];
      for (const { label, media } of bodies) {
        expect(exampleValues(media).length, label).toBeGreaterThan(0);
      }
    });

    it('sends the API version header on every response', () => {
      for (const { label, response } of listResponses(spec)) {
        expect(response.headers?.[VERSION_HEADER], label).toBeDefined();
      }
    });

    it('asks a create for both the name and the text', () => {
      expect(
        spec.components.schemas['CreateWorkflowRequest']!['required'],
      ).toEqual(['name', 'text']);
    });
  });

  describe('errors', () => {
    it('answers every error status with the one Error schema', () => {
      const errorSchema = spec.components.schemas['Error'];
      const errorBodies = listResponseBodies(spec).filter(
        ({ status }) => Number(status) >= 400,
      );
      expect(errorBodies.length).toBeGreaterThan(0);
      for (const { label, media } of errorBodies) {
        expect(media.schema, label).toBe(errorSchema);
      }
    });

    it('gives every error example a code that fits its status', () => {
      const errorSchema = spec.components.schemas['Error'];
      const misfits = cases
        .filter((c) => c.schema === errorSchema && Number(c.status) >= 400)
        .filter((c) => {
          const code = (c.value as { code: string }).code;
          return !ERROR_CODES_BY_STATUS[c.status ?? '']?.includes(code);
        })
        .map(({ label }) => label);
      expect(misfits).toEqual([]);
    });

    it('lists exactly the error codes that have a status', () => {
      const declared = spec.components.schemas['ErrorCode']?.['enum'];
      expect([...(declared as string[])].sort()).toEqual(
        Object.values(ERROR_CODES_BY_STATUS).flat().sort(),
      );
    });

    it('documents a response for every status that has an error code', () => {
      const documented = new Set(listResponses(spec).map((r) => r.status));
      const missing = Object.keys(ERROR_CODES_BY_STATUS).filter(
        (status) => !documented.has(status),
      );
      expect(missing).toEqual([]);
    });

    it('answers a method the path does not list with 405 and an Allow header', () => {
      const operations = listOperations(spec);
      for (const { method, path, operation } of operations) {
        const response = operation.responses?.['405'];
        const label = `${method} ${path}`;
        const allow = response?.headers?.['Allow'];
        expect(allow, label).toBeDefined();
        const listed = String((allow as { example?: unknown }).example)
          .split(',')
          .map((name) => name.trim())
          .sort();
        const accepted = operations
          .filter((other) => other.path === path)
          .map((other) => other.method)
          .sort();
        expect(listed, `${label} Allow`).toEqual(accepted);
        const examples = bodiesOf(response, label, '405').flatMap(({ media }) =>
          exampleValues(media),
        );
        expect(examples, label).toContainEqual(
          expect.objectContaining({ code: 'method_not_allowed' }),
        );
      }
    });

    it('says which YAML the workflow text is', () => {
      expect(spec.info.description).toMatch(
        /YAML 1\.2 read with the core schema/,
      );
    });

    it('gives LOOP_TOO_LONG at a uses value and the four USES_ codes, each at the uses value', () => {
      const diagnostic = spec.components.schemas['Diagnostic']!;
      const at = (code: string, path: string) => ({
        code,
        severity: 'error',
        file: 'root.yml',
        path,
        line: 9,
        column: 11,
        end_line: 9,
        end_column: 17,
        message: 'A message.',
      });
      for (const code of [
        'LOOP_TOO_LONG',
        'USES_TARGET_MISSING',
        'USES_TARGET_INVALID',
        'USES_CYCLE',
        'USES_TOO_DEEP',
      ]) {
        expect(
          valueMatchesSchema(diagnostic, at(code, 'stages.after.uses')),
          code,
        ).toBe(true);
      }
      const rows = spec.info.description.replace(/\s+/g, ' ');
      expect(rows).toMatch(
        /\| `LOOP_TOO_LONG` \| an `on_fail` or `uses` value \| [^|]*a `uses` stage whose used workflow checks clean counts that workflow's worst case, its own `uses` stages included, once, or `max_iterations` times in a body\.[^|]*The position is the `uses` value when the stage that takes the sum over 100 is a `uses` stage/,
      );
      for (const code of [
        'USES_TARGET_MISSING',
        'USES_TARGET_INVALID',
        'USES_CYCLE',
        'USES_TOO_DEEP',
      ]) {
        expect(rows, code).toMatch(
          new RegExp(`\\| \`${code}\` \\| the \`uses\` value \\|`),
        );
      }
    });

    it('gives the uses and with cases of WRONG_TYPE, INVALID_NAME and INVALID_VALUE', () => {
      const rows = spec.info.description.replace(/\s+/g, ' ');
      const row = (code: string) =>
        rows.match(new RegExp(`\\| \`${code}\` \\|[^|]*\\|([^|]*)\\|`))?.[1] ??
        '';
      expect(row('WRONG_TYPE')).toMatch(
        /`params`, `outputs` or `with` that is not a mapping/,
      );
      expect(row('WRONG_TYPE')).toMatch(
        /`on_fail`, `on_exhausted` or `uses` text that is not a string, or a `with` value that is not a string/,
      );
      expect(row('INVALID_NAME')).toMatch(/a `with` key among them/);
      expect(row('INVALID_NAME')).toMatch(
        /A `uses` value is neither a workflow name nor `library\/` and a workflow name/,
      );
      const invalid = row('INVALID_VALUE');
      expect(invalid).toMatch(
        /The four rules that need the used workflow to check clean are not checked for a stage with a `USES_` code, a `uses` value that is not a valid name, or a target that the check does not read\./,
      );
      expect(rows).toMatch(/\| `INVALID_VALUE` \| the value, or the key \|/);
      expect(rows).toMatch(
        /the key for `INVALID_NAME` and `INVALID_VALUE` where their rows say so/,
      );
      expect(row('USES_TOO_DEEP')).toMatch(
        /A stage reports at most one `USES_` code: `USES_CYCLE`, else `USES_TARGET_MISSING`, else `USES_TOO_DEEP`, else `USES_TARGET_INVALID`\. A check that has no way to read other files reports none of the four\./,
      );
      expect(invalid).toMatch(
        /A `with` entry reports only the first rule it fails, in this order: its type, its key's pattern, a declared param, then its value and reference\./,
      );
      expect(row('LOOP_TOO_LONG')).toMatch(
        /of 0 for a gate, the `max_iterations` of the loop of another stage in a body, and 1 for any other stage/,
      );
      expect(invalid).toMatch(
        /A `uses` stage has a stage key that this build reads other than `name`,[^.]*, except a second key that names a kind, which is only `STAGE_KIND_AMBIGUOUS`/,
      );
      expect(invalid).toMatch(/A stage with no `uses` has `with`\./);
      expect(invalid).toMatch(
        /or has text around a reference, reported at the value, or its reference is unknown, names a later stage or names an output of this stage, reported at the reference/,
      );
      expect(invalid).toMatch(
        /a `with` key is `goal` or names no param of the used workflow, reported at the key/,
      );
      expect(invalid).toMatch(
        /a param that the used workflow requires, with no default, gets no value [^.]*reported at the `uses` value once for each/,
      );
      expect(invalid).toMatch(
        /a `uses` stage whose used workflow, at any depth, has a `human_input` stage is in a loop body or is its tail, reported at the `on_fail` of the loop/,
      );
      expect(invalid).toMatch(
        /`on_exhausted: continue` is on a `uses` stage whose used workflow, at any depth, has a `human_review` stage, reported at the `on_exhausted` value/,
      );
    });

    it('describes every diagnostic code, and only those', () => {
      const declared = spec.components.schemas['DiagnosticCode']?.['enum'];
      const described = [
        ...spec.info.description.matchAll(/^\s*\|\s*`([A-Z][A-Z_]+)`\s*\|/gm),
      ].map((match) => match[1]);
      expect([...(declared as string[])].sort()).toEqual(described.sort());
    });
  });

  describe('growth', () => {
    const closed = (schema: Schema | undefined) =>
      collectObjects(schema).filter((node) => isRecord(node['properties']));

    // A request object that lists its properties must refuse any other
    // field. The exception is a mapping whose keys are named by a pattern
    // and whose values have a schema of their own, as a run's `params` is:
    // a key the pattern refuses never reaches the server, and a key it
    // allows but the workflow does not declare is `bad_params`.
    const named = (node: Schema) =>
      node['propertyNames'] !== undefined &&
      isRecord(node['additionalProperties']);

    it('refuses unknown fields in every request', () => {
      for (const { label, media } of listRequestBodies(spec)) {
        const open = closed(media.schema).filter(
          (node) => node['additionalProperties'] !== false && !named(node),
        );
        expect(open, label).toEqual([]);
      }
    });

    it('accepts unknown fields in every response', () => {
      for (const { label, media } of listResponseBodies(spec)) {
        const shut = collectObjects(media.schema).filter(
          (node) => node['additionalProperties'] === false,
        );
        expect(shut, label).toEqual([]);
      }
    });
  });

  describe('examples', () => {
    it('has examples to check', () => {
      expect(cases.length).toBeGreaterThan(0);
    });

    it('has examples that match their schema', () => {
      const mismatches = cases
        .filter(({ schema, value }) => !valueMatchesSchema(schema, value))
        .map(({ label }) => label);
      expect(mismatches).toEqual([]);
    });

    it('has a hash that is the SHA-256 of the text next to it', () => {
      const documents = valuesFor(
        cases,
        spec.components.schemas['WorkflowDocument']!,
      );
      const withText = documents.filter((d) => typeof d['text'] === 'string');
      expect(withText.length).toBeGreaterThan(0);
      for (const document of withText) {
        expect(document['hash']).toBe(sha256(document['text'] as string));
      }
    });

    it('has a saved hash that matches the text that was sent', () => {
      const requests = valuesFor(
        cases,
        spec.components.schemas['SaveRequest']!,
      );
      const update = requests.find((r) => r['base_hash'] !== null)!;
      const [saved] = valuesFor(
        cases,
        spec.components.schemas['SaveResponse']!,
      );
      expect(saved?.['hash']).toBe(sha256(update['text'] as string));
      const [loaded] = valuesFor(
        cases,
        spec.components.schemas['WorkflowDocument']!,
      );
      expect(update['base_hash']).toBe(loaded?.['hash']);
    });

    describe('against the text they are about', () => {
      let pairs: TextAndAnswer[];
      beforeAll(() => {
        pairs = listTextsAndAnswers(spec);
      });

      it('has a text for every answer that has a view or diagnostics', () => {
        const paired = new Set(pairs.map(({ answer }) => answer));
        const unpaired = cases
          .flatMap(({ value }) => collectObjects(value))
          .filter((node) => 'view' in node || 'diagnostics' in node)
          .filter((node) => !paired.has(node));
        expect(unpaired).toEqual([]);
      });

      it('has a view that is what its own text says', () => {
        const withView = pairs.filter(({ answer }) => isRecord(answer['view']));
        expect(withView.length).toBeGreaterThan(0);
        for (const { label, text, answer } of withView) {
          expect(viewAgreesWithText(answer['view'], text), label).toBe(true);
        }
      });

      it('has a view that is its text read as YAML, with the name filled in', () => {
        const withView = pairs.filter(({ answer }) => isRecord(answer['view']));
        for (const { label, text, answer } of withView) {
          const read = parse(text, { version: '1.2' }) as {
            stages: Record<string, unknown>[];
          };
          const places = stagePlacesOf(text);
          const stages = read.stages.map((stage, index) => ({
            ...stage,
            ...places[index],
          }));
          const documentName = String(answer['name'] ?? 'hello');
          const inferredName = documentName.startsWith('library/')
            ? documentName.slice('library/'.length)
            : documentName;
          expect(answer['view'], label).toEqual({
            name: inferredName,
            ...read,
            stages,
          });
        }
      });

      it('has a diagnostic that points at the name in its message', () => {
        const found = diagnosticsOf(pairs).filter(({ d }) =>
          POINTS_AT_NAME.has(String(d['code'])),
        );
        expect(found.length).toBeGreaterThan(0);
        for (const { label, text, d } of found) {
          expect(textBetween(text, d), label).toBe(
            quotedIn(String(d['message'])),
          );
        }
      });

      it('has a diagnostic of another code that points at some text', () => {
        const found = diagnosticsOf(pairs).filter(
          ({ d }) => !POINTS_AT_NAME.has(String(d['code'])),
        );
        expect(found.length).toBeGreaterThan(0);
        for (const { label, text, d } of found) {
          expect(textBetween(text, d).trim(), label).not.toBe('');
        }
      });

      it('reports a repeated key at the later one', () => {
        const { text, answer } = pairs.find(
          ({ label }) => label === 'check duplicateKey',
        )!;
        const [diagnostic] = answer['diagnostics'] as Record<string, unknown>[];
        const secondIntent = linesStartingWith(text, 'intent:')[1];
        expect(diagnostic?.['code']).toBe('DUPLICATE_KEY');
        expect(diagnostic).toMatchObject({
          line: secondIntent,
          column: 1,
          end_line: secondIntent,
          end_column: 1 + 'intent'.length,
        });
      });

      it('reports a repeated unknown key at the first and at each later one', () => {
        const { text, answer } = pairs.find(
          ({ label }) => label === 'check unknownKeyTwice',
        )!;
        const [first, later] = linesStartingWith(text, 'owner:');
        const found = (answer['diagnostics'] as Record<string, unknown>[]).map(
          (d) => [d['code'], d['line'], d['path']],
        );
        expect(found).toEqual([
          ['UNKNOWN_KEY', first, 'owner'],
          ['DUPLICATE_KEY', later, 'owner'],
        ]);
      });

      it('keeps keys whose text differs apart, even when they read alike', () => {
        const { answer } = pairs.find(
          ({ label }) => label === 'check distinctKeys',
        )!;
        const found = (answer['diagnostics'] as Record<string, unknown>[]).map(
          (d) => [d['code'], d['path']],
        );
        expect(found).toEqual([
          ['UNKNOWN_KEY', 'True'],
          ['UNKNOWN_KEY', 'true'],
          ['UNKNOWN_KEY', '1.0'],
          ['UNKNOWN_KEY', '1'],
        ]);
      });

      it('says how keys are compared and which are not supported', () => {
        const description = spec.info.description;
        expect(description).toMatch(
          /before they are read as a number, boolean or null/,
        );
        expect(description).toMatch(/`1` and `'1'` are one key/);
        expect(description).toMatch(/a key that is not a scalar/);
      });
    });

    it('has the run that is already active in an already_running answer', () => {
      const busy = cases
        .map((c) => c.value)
        .filter((v) => isRecord(v) && v['code'] === 'already_running');
      expect(busy.length).toBeGreaterThan(0);
      for (const answer of busy) {
        expect(answer).toHaveProperty('run_id');
      }
    });

    it('has a conflict with and without the hash of the file now', () => {
      const body = jsonBodyOf(spec, 'PUT /api/workflow', '409');
      const changed = namedExample(body, 'changed');
      const exists = namedExample(body, 'exists');
      const deleted = namedExample(body, 'deleted');
      expect(changed).toHaveProperty('current_hash');
      expect(exists).toHaveProperty('current_hash');
      expect(deleted).not.toHaveProperty('current_hash');
      expect([changed['code'], exists['code'], deleted['code']]).toEqual([
        'conflict',
        'conflict',
        'conflict',
      ]);
      expect(spec.info.description).toMatch(
        /for a file that does not exist[^.]*is also 409 `conflict`, with no `current_hash`/s,
      );
    });

    it('has check answers that add up', () => {
      const answers = valuesFor(
        cases,
        spec.components.schemas['CheckResponse']!,
      );
      expect(answers.length).toBeGreaterThan(1);
      for (const answer of answers) {
        expect(checkResponseProblems(answer)).toEqual([]);
        const diagnostics = answer['diagnostics'] as Record<string, unknown>[];
        expect(diagnosticRangeProblems(diagnostics)).toEqual([]);
      }
    });

    it('has runs that keep the promises of a run', () => {
      const answers = valuesFor(
        cases,
        spec.components.schemas['RunStatusResponse']!,
      );
      const statuses = answers.map(
        (a) => (a['run'] as { status: string }).status,
      );
      // One running run is the example of `getRun`, the other the 202 of `stopRun`.
      // The third running run is the 200 of `answerStage`, and the waiting one is an example of `getRun`.
      expect(statuses.sort()).toEqual([
        'halted',
        'passed',
        'running',
        'running',
        'running',
        'waiting',
      ]);
      for (const answer of answers) {
        expect(runProblems(answer['run'] as Record<string, unknown>)).toEqual(
          [],
        );
      }
    });
  });

  describe('library document response shapes', () => {
    const response = (route: string) => {
      const media = jsonBodyOf(spec, route, '200');
      return {
        schema: media.schema!,
        example: media.example as Record<string, unknown>,
      };
    };

    it.each([
      ['name', 'hello'],
      ['read_only', false],
      ['text', null],
      ['hash', null],
      ['view', null],
    ])('rejects a ready detail with %s changed', (key, value) => {
      const { schema, example } = response('GET /api/library/{name}');
      expect(valueMatchesSchema(schema, { ...example, [key]: value })).toBe(
        false,
      );
    });

    it.each([
      ['name', 'library/k-adversarial-pull-request-review'],
      ['read_only', true],
      ['text', null],
      ['hash', null],
      ['view', null],
    ])('rejects a copy with %s changed', (key, value) => {
      const { schema, example } = response('POST /api/library/{name}/copy');
      expect(valueMatchesSchema(schema, { ...example, [key]: value })).toBe(
        false,
      );
    });
    it('documents name conflicts and active runs on copy', () => {
      const body = jsonBodyOf(spec, 'POST /api/library/{name}/copy', '409');
      expect(namedExample(body, 'conflict')).toMatchObject({
        code: 'conflict',
      });
      expect(namedExample(body, 'busy')).toMatchObject({
        code: 'already_running',
        run_id: expect.any(String),
      });
      expect(spec.info.description.replace(/\s+/g, ' ')).toMatch(
        /Version 1\.13\.0 only adds `already_running` to the copy operation/,
      );
    });

    it('keeps ordinary workflow identities out of library lookup space', () => {
      const detail = response('GET /api/library/{name}').example;
      const view = detail['view'] as Record<string, unknown>;
      expect(
        valueMatchesSchema(spec.components.schemas['WorkflowView']!, {
          ...view,
          name: detail['name'],
        }),
      ).toBe(false);
      const ordinary = namedExample(
        jsonBodyOf(spec, 'GET /api/workflow', '200'),
        'existing',
      );
      expect(
        valueMatchesSchema(spec.components.schemas['WorkflowDocument']!, {
          ...ordinary,
          name: detail['name'],
        }),
      ).toBe(false);
    });

    it('matches detail and copy view identities to their requests', () => {
      const detail = response('GET /api/library/{name}').example;
      const detailView = detail['view'] as Record<string, unknown>;
      expect(detailView['name']).toBe(
        String(detail['name']).slice('library/'.length),
      );
      const copy = response('POST /api/library/{name}/copy').example;
      const copyView = copy['view'] as Record<string, unknown>;
      const request = jsonBodyOf(spec, 'POST /api/library/{name}/copy')
        .example as Record<string, unknown>;
      expect(copy['name']).toBe(request['as']);
      expect(copyView['name']).toBe(request['as']);
    });

    it('requires unique lookup ids in a library list', () => {
      const media = jsonBodyOf(spec, 'GET /api/library', '200');
      const list = media.example as { entries: Record<string, unknown>[] };
      const unique = (entries: Record<string, unknown>[]) =>
        new Set(entries.map((entry) => entry['name'])).size === entries.length;
      expect(unique(list.entries)).toBe(true);
      expect(unique([...list.entries, { ...list.entries[0]! }])).toBe(false);
      expect(JSON.stringify(spec.components.schemas['LibraryList'])).toContain(
        'Lookup ids are unique',
      );
    });
    it('bounds the list and each display string', () => {
      const libraryList = spec.components.schemas['LibraryList']!;
      const entries = Array.from({ length: 100 }, (_, index) => ({
        name: `library/workflow-${index}`,
        title: 't'.repeat(120),
        summary: 's'.repeat(240),
        status: 'planned',
        waits: 'w'.repeat(240),
      }));
      expect(valueMatchesSchema(libraryList, { entries })).toBe(true);
      expect(
        valueMatchesSchema(libraryList, {
          entries: [...entries, { ...entries[0]!, name: 'library/overflow' }],
        }),
      ).toBe(false);
      for (const key of ['title', 'summary', 'waits'] as const) {
        const tooLong = key === 'title' ? 'x'.repeat(121) : 'x'.repeat(241);
        expect(
          valueMatchesSchema(libraryList, {
            entries: [{ ...entries[0]!, [key]: tooLong }],
          }),
        ).toBe(false);
      }
    });
  });

  describe('what two servers must do alike', () => {
    const words = (text: string) => text.replace(/\s+/g, ' ');

    it('makes a save check the hash and write as one step, and create exclusively', () => {
      const description = words(spec.info.description);
      expect(description).toMatch(
        /Checking `base_hash` and writing are one step with respect to any other save/,
      );
      expect(description).toMatch(
        /of two saves with the same `base_hash`, one succeeds and the other is 409 `conflict`/,
      );
      expect(description).toMatch(
        /With a `base_hash` of `null` the server creates the file exclusively/,
      );
      const save = spec.paths['/api/workflow']?.['put']?.description ?? '';
      expect(words(save)).toMatch(
        /check of `base_hash` and the write are one step/,
      );
    });

    it('starts the 60 second launch window when the address is printed', () => {
      const fromPrint =
        /60 seconds (of|from)\s+the moment the server prints the launch address/;
      const session = spec.paths['/api/session']?.['post']?.description ?? '';
      expect(words(spec.info.description)).toMatch(fromPrint);
      expect(words(session)).toMatch(fromPrint);
    });
  });

  describe('the page and the token', () => {
    const words = (text: string) => text.replace(/\s+/g, ' ');

    it('requires the page to carry frame-ancestors in a response header', () => {
      const text = words(spec.info.description);
      expect(text).toMatch(/\*\*The page\.\*\*/);
      expect(text).toMatch(/response header/);
      expect(text).toContain("frame-ancestors 'none'");
    });

    it('lets the client keep the token in sessionStorage only', () => {
      const text = words(spec.info.description);
      expect(text).toMatch(/`sessionStorage` of its browser tab/);
      expect(text).toMatch(/not in `localStorage`/);
      expect(text).toMatch(/no idle\s+timeout/);
    });
  });

  describe('the workflow format', () => {
    const schema = (name: string) => spec.components.schemas[name]!;
    const words = (text: string) => text.replace(/\s+/g, ' ');

    it('requires a format, a version, an intent and stages in a view', () => {
      expect(schema('WorkflowView')['required']).toEqual([
        'format',
        'version',
        'name',
        'intent',
        'stages',
      ]);
    });

    it('takes the semantic version X.Y.Z and refuses 1.1', () => {
      const version = schema('Version');
      for (const good of ['0.1.0', '1.0.0', '10.20.30']) {
        expect(valueMatchesSchema(version, good), good).toBe(true);
      }
      for (const bad of ['1.1', '1', '1.0.0.0', '01.0.0', '1.0.0-rc.1', '']) {
        expect(valueMatchesSchema(version, bad), bad).toBe(false);
      }
    });

    it('takes a path of segments that are not empty, . or .. and refuses the rest', () => {
      const path = schema('Path');
      const good = [
        'README.md',
        'docs/design.md',
        '.hidden/x',
        'a..b',
        '...',
        'a b',
        'ab:c',
        'a/b:c',
        'a/b/c.md',
        'a\u2028b',
        'a\u2029b',
      ];
      const bad = [
        '',
        '/abs',
        '/',
        '..',
        '../x',
        'a/../b',
        'a/..',
        '.',
        './README.md',
        'a/./b',
        'a/.',
        'docs/',
        'a//b.md',
        'a\\b.md',
        'C:/x.md',
        'c:x',
        'a:b.md',
        'a\nb.md',
        'a\tb.md',
        'a\u0000b',
        'a\u007fb',
        'a\u0085b',
      ];
      for (const text of good) {
        expect(valueMatchesSchema(path, text), JSON.stringify(text)).toBe(true);
      }
      for (const text of bad) {
        expect(valueMatchesSchema(path, text), JSON.stringify(text)).toBe(
          false,
        );
      }
    });

    it('links the specification for the path rule', () => {
      expect(schema('Path').description).toContain(
        'workflows-spec.md#rules-for-every-file',
      );
      expect(spec.info.description).toContain(
        'workflows-spec.md#rules-for-every-file',
      );
    });

    it('takes a check with exactly one of file and run', () => {
      const check = schema('Check');
      expect(valueMatchesSchema(check, { id: 'a', file: 'A.md' })).toBe(true);
      expect(valueMatchesSchema(check, { id: 'a', run: ['make'] })).toBe(true);
      expect(valueMatchesSchema(check, { id: 'a' })).toBe(false);
      expect(
        valueMatchesSchema(check, { id: 'a', file: 'A.md', run: ['make'] }),
      ).toBe(false);
    });

    it('lists each key of the key tables once', () => {
      const description = spec.info.description;
      const keys = [...description.matchAll(/^\s*\|\s*`([^`]+)`\s*\|/gm)]
        .map((match) => match[1] as string)
        .filter((key) => !/^[A-Z_]+$/.test(key));
      expect(keys.length).toBeGreaterThan(15);
      expect(new Set(keys).size).toBe(keys.length);
    });

    it('limits the nesting of YAML to 32 levels and reports it as unsupported', () => {
      const row = spec.info.description
        .split('\n')
        .find((line) => line.trimStart().startsWith('| `YAML_UNSUPPORTED`'));
      expect(row).toMatch(/nested deeper than 32 levels/);
      expect(row).toMatch(/The root is level 1/);
    });

    it('gives a stage of a view its kind, of the kinds this version knows', () => {
      const kind = spec.components.schemas['StageKind']!;
      expect(kind['enum']).toEqual(['agent', 'human_review', 'human_input']);
      expect(spec.components.schemas['Stage']!['required']).toEqual(
        expect.arrayContaining(['kind', 'range']),
      );
    });

    it('says that version 1.5.0 only adds the fields of a stage', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.5\.0 only adds: the answer of `GET \/api\/workflow` gains `stage_fields`/,
      );
    });

    it('says that version 1.4.0 only adds the list of agents', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.4\.0 only adds: the operation `listAgents`/,
      );
    });

    it('says that version 1.3.0 only adds the kind and the lines of a stage', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.3\.0 only adds: each stage of a view gains `kind` and `range`/,
      );
    });

    it('says what the stub does with a prompt_file', () => {
      expect(words(spec.info.description)).toMatch(
        /The stub reads no files, so it checks the path rules of a `prompt_file` and nothing else/,
      );
    });

    it('says that version 1.14.0 adds stage outcomes', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.14\.0 only adds the optional `stages\[\]\.outcome` key and field/,
      );
    });

    it('says that version 1.15.0 only adds the create operation', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.15\.0 only adds the operation `createWorkflow`/,
      );
    });

    it('says that version 1.15.1 refuses a goal with a NUL character', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.15\.1 adds nothing: a `goal` that holds a NUL character is refused with 422 `bad_params`/,
      );
    });

    it('says that version 1.16.1 only describes what a server does with run events', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.16\.1 follows 1\.15\.1 and adds nothing: it only describes what a server does with run events, in the paragraph "Run events, as a server does them", and no call changes/,
      );
    });

    it('says that version 1.17.0 only adds the no_project code and where a new file goes', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.17\.0 only adds the error code `no_project`, and says where `createWorkflow` and a Library copy write: the project's workflow folder/,
      );
    });

    it('says that version 1.17.9 only makes the operation text of the events say what the paragraph says', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.17\.9 adds nothing: it makes the operation text of `getRunEvents` and its 400 response say the same as that paragraph for an `after` above the last `seq` of a run that has ended, and no call changes/,
      );
    });

    it('says that version 1.17.10 only adds finished_at and harness to a run of the list', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.17\.10 only adds: a run in the list of `listRuns` gains `finished_at` and `harness`, with the value that `GET \/api\/runs\/\{id\}` gives for the same run\. No request changes/,
      );
    });

    it('says that version 1.29.0 lets a run start wait up to 12 seconds for a person and adds two 409 codes', () => {
      const description = words(spec.info.description);
      expect(description).toMatch(
        /Version 1\.29\.0 adds: `POST \/api\/run` can take up to 12 seconds to answer while a person answers a question in the terminal of `konductor flow view`, and the codes `trust_pending` and `trust_declined`\. A client gives that call at least 15 seconds\. A client with a shorter timeout can see its call abort, and the page then says it is not known whether the run started\. A client that does not know the codes treats them like any other 409/,
      );
      expect(description).toMatch(
        /A client that does not know the codes treats them like any other 409\. The question shows the text of the workflow, and a yes trusts that text\. The goal and the params of a Run are not part of it, so a later Run of the same bytes with other values asks nothing\. A question that would take more than 200 rows plus the closing three lines, or 16 KiB, is not asked, and the answer is `trust_required`\. While a question is open, every other start is answered `trust_pending`\./,
      );
      const run = spec.paths['/api/run']?.['post'] as unknown as {
        description: string;
      };
      expect(words(run.description)).toMatch(
        /returns with its id, at once unless the workflow is not trusted and `flow view` can ask a person, which can take up to 12 seconds/,
      );
    });

    it('puts trust_pending and trust_declined at the step of trust_required, and gives trust_declined a fix', () => {
      expect(words(spec.info.description)).toMatch(
        /`trust_pending` and `trust_declined` come at the same step as `trust_required`, and take its place when `flow view` asks a person/,
      );
      const body = jsonBodyOf(spec, 'POST /api/run', '409');
      expect(namedExample(body, 'pending')).toEqual({
        error: 'A trust question is already open in the terminal of flow view.',
        code: 'trust_pending',
      });
      const fix =
        'Run `konductor flow trust hello` in a terminal in the project folder, then press Run again.';
      expect(namedExample(body, 'declined')).toEqual({
        error:
          'You answered no in the flow view terminal, so it will not ask about this version of the recipe again until flow view restarts.',
        code: 'trust_declined',
        reason: 'declined',
        fix,
      });
      expect(namedExample(body, 'untrusted')).toEqual({
        error:
          'This recipe is not trusted yet, and flow view cannot ask in its terminal.',
        code: 'trust_required',
        reason: 'cannot_ask',
        fix,
      });
      expect(namedExample(body, 'cooldown')).toEqual({
        error:
          'A trust question ended moments ago, so flow view waits 10 seconds before it asks again.',
        code: 'trust_required',
        reason: 'cooldown',
        fix,
      });
      expect(namedExample(body, 'capped')).toEqual({
        error:
          'flow view stopped asking after three questions went unanswered or were refused. It asks again after it restarts.',
        code: 'trust_required',
        reason: 'capped',
        fix,
      });
      expect(namedExample(body, 'ended')).toEqual({
        error:
          'The question in the flow view terminal ended before an answer, so nothing was trusted.',
        code: 'trust_required',
        reason: 'ended',
        fix,
      });
      expect(namedExample(body, 'stopping')).toEqual({
        error: 'flow view is stopping, so nothing was trusted.',
        code: 'trust_required',
        reason: 'stopping',
        fix,
      });
      expect(namedExample(body, 'locked')).toEqual({
        error:
          'A run is using this project right now, so flow view cannot ask. Wait for it to end, then press Run again.',
        code: 'trust_required',
        reason: 'locked',
        fix,
      });
      expect(namedExample(body, 'unanswered')).toEqual({
        error: 'The question in the flow view terminal timed out.',
        code: 'trust_required',
        reason: 'timed_out',
        fix,
      });
      const codes = (
        spec.components.schemas['ErrorCode'] as unknown as { enum: string[] }
      ).enum;
      expect(codes).toEqual(
        expect.arrayContaining(['trust_pending', 'trust_declined']),
      );
    });

    it('documents every reason of a trust refusal next to fix, and no example uses another', () => {
      const reasons = [
        'timed_out',
        'cooldown',
        'capped',
        'declined',
        'ended',
        'stopping',
        'cannot_ask',
        'locked',
      ];
      const error = spec.components.schemas['Error'] as unknown as {
        properties: { reason: { description: string } };
      };
      for (const reason of reasons) {
        expect(error.properties.reason.description, reason).toContain(
          `- \`${reason}\`:`,
        );
      }
      expect(words(spec.info.description)).toMatch(
        /Both carry an optional `reason` \(`timed_out`, `cooldown`, `capped`, `declined`, `ended`, `stopping`, `cannot_ask` or `locked`\)/,
      );
      // Every example of a trust refusal, on the Run and the resume, carries one of them.
      for (const call of ['POST /api/run', 'POST /api/runs/{id}/resume']) {
        const body = jsonBodyOf(spec, call, '409');
        const examples = Object.values(
          (body as unknown as { examples: Record<string, { value: unknown }> })
            .examples,
        ).map((entry) => entry.value as { code: string; reason?: string });
        for (const example of examples) {
          if (
            example.code === 'trust_required' ||
            example.code === 'trust_declined'
          ) {
            expect(reasons, JSON.stringify(example)).toContain(example.reason);
          }
        }
      }
    });

    it('says that version 1.18.0 only adds the project root and the two calls of your workflows', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.18\.0 only adds: the session gains `project_root`, and the operations `listWorkflows` and `openWorkflow`/,
      );
    });

    it('says that version 1.37.0 only adds the typed input route', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.37\.0 only adds: the operation `sendStageInput`, the error codes `input_command`, `not_this_server`, `input_off`, `stage_ending` and `input_limit`, and `RunStage\.input_open` and `input_ends_at`\. A client that does not call `sendStageInput` is not affected\./,
      );
    });

    it('says that version 1.23.0 only adds the whole goal of a run', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.23\.0 only adds: a run gains `goal`, the whole goal it started with\. A client that does not read it is not affected\./,
      );
    });

    it('says that version 1.30.0 adds no_workflow_open and lets the session leave out root', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.30\.0 adds the error code `no_workflow_open` \(409\), and `root` of the session may be left out/,
      );
    });

    it('makes the root of a session optional, and a root that is there a name', () => {
      const session = spec.components.schemas['SessionResponse']!;
      expect(session['required']).not.toContain('root');
      const property = (session['properties'] as Record<string, Schema>)[
        'root'
      ]!;
      expect(valueMatchesSchema(property, 'hello')).toBe(true);
      expect(valueMatchesSchema(property, null)).toBe(false);
    });

    it('names no_workflow_open in the 409 of all four calls that need a root, and lists it as an error code', () => {
      const calls = [
        'GET /api/workflow',
        'PUT /api/workflow',
        'POST /api/validate',
        'POST /api/run',
      ];
      for (const call of calls) {
        const [method, path] = call.split(' ') as [string, string];
        const answer =
          spec.paths[path]?.[method.toLowerCase()]?.responses?.['409'];
        // The answer is the description of the 409, or a shared answer with an example that has the code and a `fix`.
        expect(JSON.stringify(answer), call).toContain('no_workflow_open');
      }
      for (const call of ['GET /api/workflow', 'POST /api/validate']) {
        const [method, path] = call.split(' ') as [string, string];
        const answer =
          spec.paths[path]?.[method.toLowerCase()]?.responses?.['409'];
        expect(JSON.stringify(answer), call).toContain('"fix"');
      }
      const errorCode = spec.components.schemas['ErrorCode']!;
      expect(errorCode['enum']).toContain('no_workflow_open');
    });

    it('puts the 409 of a session with no workflow in the order of checks, before the hash and the text', () => {
      const text = words(spec.info.description);
      expect(text).toMatch(
        /`name` is the root \(with no workflow open: 409 `no_workflow_open`, whatever the name\), `base_hash` format, the workflow text/,
      );
      expect(text).toMatch(
        /before 403 and 404 about the name, before the `base_hash` format \(400 `bad_hash`\), and before the 413 and 422 checks of the text/,
      );
    });

    it('puts no_workflow_open before the trust refusals, and tells the versions in order', () => {
      const text = words(spec.info.description);
      expect(text).toMatch(
        /For `startRun` it also comes before 409 `trust_required`, `trust_pending` and `trust_declined`: with no workflow open there is nothing to trust, so nothing is asked in the terminal of `flow view` and nothing is trusted/,
      );
      const at = (needle: string): number => text.indexOf(needle);
      expect(at('Version 1.23.0 only adds')).toBeGreaterThan(-1);
      expect(at('Version 1.28.0 only adds')).toBeGreaterThan(
        at('Version 1.23.0'),
      );
      expect(at('Version 1.29.0 adds')).toBeGreaterThan(at('Version 1.28.0'));
      expect(at('Version 1.30.0 adds')).toBeGreaterThan(at('Version 1.29.0'));
    });

    it('says that version 1.31.0 only adds the detail of a blocked stage', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.31\.0 only adds: a blocked stage of a run, and the `stage_state` event that blocks it, may have `detail`\. A client that does not read it is not affected\./,
      );
    });

    it('says that version 1.32.0 only adds the params of a run', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.32\.0 only adds: a run read through `GET \/api\/runs\/\{id\}` gains `params`, every param value it started with\. A client that does not read it is not affected\./,
      );
    });

    it('says that version 1.33.0 only adds a run of a Library entry', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.33\.0 only adds: `startRun` takes the `library\/<name>` of a ready Library entry and runs it as it ships, and the session lists the capability `startLibraryRun` when it does\. Every other name that is not the root is still `read_only_workflow`/,
      );
    });

    it('says that version 1.34.0 only adds resumeRun, cannot_resume and resumed_from', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.34\.0 only adds: the operation `resumeRun`, the error code `cannot_resume` with its `reason`, and `resumed_from` on a run that a resume started\. A client that does not call `resumeRun` is not affected\./,
      );
    });

    it('takes an optional from_stage to resume from and nothing else', () => {
      const request = spec.components.schemas['ResumeRequest']!;
      expect(valueMatchesSchema(request, {})).toBe(true);
      expect(valueMatchesSchema(request, { from_stage: 'write' })).toBe(true);
      expect(valueMatchesSchema(request, { from_stage: 1 })).toBe(false);
      expect(valueMatchesSchema(request, { params: {} })).toBe(false);
      const resumed = spec.components.schemas['RunResumed']!;
      expect(resumed['required']).toEqual(['run_id', 'resumed_from']);
    });

    it('says that version 1.36.0 only adds the typed input key', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.36\.0 only adds the optional `stages\[\]\.typed_input` key and the `Stage\.typed_input` field\. A client that does not read it is not affected\./,
      );
    });

    it('makes the project root of a session an optional display string', () => {
      const session = spec.components.schemas['SessionResponse']!;
      expect(session['required']).not.toContain('project_root');
      const property = (session['properties'] as Record<string, Schema>)[
        'project_root'
      ]!;
      expect(valueMatchesSchema(property, '~/work/app')).toBe(true);
      expect(valueMatchesSchema(property, '')).toBe(false);
    });

    it('says that version 1.38.0 adds the stage output read', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.38\.0 only adds: the operation `getStageOutput` and the error code `no_output`, and a stage of a run gains `output_bytes`/,
      );
    });

    it('says that version 1.38.1 changes descriptions only and lets a Library run be resumed', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.38\.1 changes descriptions only: .* No call answers differently\./,
      );
      const resume =
        spec.paths['/api/runs/{id}/resume']?.['post']?.description ?? '';
      expect(words(resume)).toMatch(
        /A run of a ready Library entry can be resumed as well: as for its start, it needs trust only for a `run` check, and trust is named `library\/<name>`\./,
      );
    });

    it('makes output_bytes of a stage optional and a stage output whole records', () => {
      const stage = spec.components.schemas['RunStage']!;
      expect(stage['required']).not.toContain('output_bytes');
      expect(
        valueMatchesSchema(stage, {
          kind: 'agent',
          status: 'passed',
          outputs: [],
          output_bytes: 60,
        }),
      ).toBe(true);
      const output = spec.components.schemas['StageOutput']!;
      const read = {
        size: 60,
        next_offset: 60,
        records: [{ kind: 'final', text: 'Done.' }],
        finished: true,
      };
      expect(valueMatchesSchema(output, read)).toBe(true);
      expect(
        valueMatchesSchema(output, { ...read, records: [{ kind: 'final' }] }),
      ).toBe(false);
      expect(
        valueMatchesSchema(output, {
          ...read,
          records: [{ kind: 'later', text: 'x' }],
        }),
      ).toBe(true);
    });

    it('says that version 1.38.0 also adds the prompt record of a stage output', () => {
      expect(words(spec.info.description)).toMatch(
        /It also adds the record kind `prompt` of a stage's output/,
      );
      expect(words(spec.info.description)).toMatch(
        /The prompt holds the goal and the param values, and is cleaned as the other records are\. That is best effort: it can miss a secret that does not look like one\./,
      );
      const kind = (
        spec.components.schemas['StageOutputRecord']!['properties'] as Record<
          string,
          Schema
        >
      )['kind']!;
      expect(words(kind['description'] as string)).toMatch(
        /`prompt` for the prompt the session was given, which comes first in the file/,
      );
    });

    it('says that version 1.39.0 adds trusted and can_ask_trust to a workflow document', () => {
      const description = words(spec.info.description);
      expect(description).toMatch(
        /Version 1\.39\.0 only adds: a workflow document gains `trusted` and `can_ask_trust`\./,
      );
      expect(description).toMatch(
        /`trusted` is true when the workflow as stored would start without a trust question\. `can_ask_trust` is true when `flow view` can ask a person about it in its terminal now\. Both are read-only\./,
      );
      expect(description).toMatch(/never as a promise/);
      expect(description).toMatch(
        /an absent field as unknown, not as trusted\. A client that does not read them is not affected\. No call grants trust\./,
      );
      const can = (
        spec.components.schemas['WorkflowDocumentFields']![
          'properties'
        ] as Record<string, Schema>
      )['can_ask_trust']!;
      expect(words(can['description'] as string)).toMatch(
        /has not said no to these bytes since `flow view` started/,
      );
      expect(words(can['description'] as string)).not.toMatch(/session/);
      expect(description).toMatch(
        /A `trust_declined` answer also carries a `fix` that names the command, as `trust_required` does, which a server before 1\.39\.0 leaves out\./,
      );
      // The schema says what a client does with a field an older server leaves out.
      const fieldsSchema = spec.components.schemas['WorkflowDocumentFields']!;
      expect(words(fieldsSchema['description'] as string)).toMatch(
        /This server always sends `trusted` and `can_ask_trust`; a client still treats an absent field as unknown, because older servers do not send them\./,
      );
      expect(words(can['description'] as string)).toMatch(
        /false after any `trust_required`, `trust_declined` or `trust_pending` answer until it loads the document again/,
      );
      expect(description).toMatch(
        /`can_ask_trust` can be true for a workflow that is already trusted, so a client reads it only when `trusted` is false\./,
      );
      expect(description).toMatch(
        /It is a hint: the question can still be refused as too long or unavailable\./,
      );
      expect(words(can['description'] as string)).toMatch(
        /It can be true while `trusted` is true, when the bytes have a trust record and a question could still be put, so a client reads it only when `trusted` is false\./,
      );
      expect(words(can['description'] as string)).toMatch(
        /false when a person cannot be asked, when the bytes need no confirmation/,
      );
      // The 1.39.0 paragraph comes after the newest one before it.
      expect(description.indexOf('Version 1.39.0')).toBeGreaterThan(
        description.indexOf('Version 1.38.0'),
      );
      expect(words(spec.info.description)).toMatch(
        /A page can use `trusted` and `can_ask_trust` to show its own explanation before it presses Run\./,
      );
    });

    it('requires trusted and can_ask_trust on every workflow document and nowhere else', () => {
      const fields = spec.components.schemas['WorkflowDocumentFields']!;
      expect(fields['required']).toEqual(
        expect.arrayContaining(['trusted', 'can_ask_trust']),
      );
      const properties = fields['properties'] as Record<string, Schema>;
      expect(properties['trusted']!['type']).toBe('boolean');
      expect(properties['can_ask_trust']!['type']).toBe('boolean');
      // Every document answer inherits the two fields from the one shared schema.
      for (const name of [
        'WorkflowDocument',
        'ReadyLibraryDocument',
        'NewWorkflowDocument',
        'LibraryCopyDocument',
        'OpenedWorkflowDocument',
      ]) {
        // The schemas are read with their references resolved, so the shared fields are inside.
        const text = JSON.stringify(spec.components.schemas[name]);
        expect(text, name).toContain('"can_ask_trust"');
        expect(text, name).toContain('"trusted"');
      }
      // Not on a check of unsaved text and not on the answer of a save.
      for (const name of ['CheckResponse', 'SaveResponse']) {
        const schema = spec.components.schemas[name]!;
        expect(schema['required'] ?? [], name).not.toContain('trusted');
        expect(
          Object.keys((schema['properties'] ?? {}) as object),
          name,
        ).not.toContain('can_ask_trust');
      }
    });

    it.each([
      ['GET /api/workflow'],
      ['POST /api/workflow/open'],
      ['POST /api/workflows'],
      ['GET /api/library/{name}'],
      ['POST /api/library/{name}/copy'],
    ])('gives %s both fields in its example', (route) => {
      const media = jsonBodyOf(spec, route, '200');
      const example =
        route === 'GET /api/workflow'
          ? namedExample(media, 'existing')
          : (media.example as Record<string, unknown>);
      expect(typeof example['trusted']).toBe('boolean');
      expect(typeof example['can_ask_trust']).toBe('boolean');
    });

    it('rejects a document without the trust fields', () => {
      const media = jsonBodyOf(spec, 'GET /api/workflow', '200');
      const example = namedExample(media, 'existing');
      expect(valueMatchesSchema(media.schema!, example)).toBe(true);
      for (const key of ['trusted', 'can_ask_trust']) {
        const rest: Record<string, unknown> = { ...example };
        delete rest[key];
        expect(valueMatchesSchema(media.schema!, rest), key).toBe(false);
        expect(
          valueMatchesSchema(media.schema!, { ...example, [key]: 'yes' }),
          key,
        ).toBe(false);
      }
    });

    it('lists a workflow of your folders by name, scope and path, never a shipped one', () => {
      const entry = spec.components.schemas['LocalWorkflow']!;
      const row = {
        name: 'hello',
        scope: 'project',
        path: '~/work/app/.konductor/workflows/hello.yml',
      };
      expect(valueMatchesSchema(entry, row)).toBe(true);
      expect(valueMatchesSchema(entry, { ...row, scope: 'user' })).toBe(true);
      expect(valueMatchesSchema(entry, { ...row, scope: 'shipped' })).toBe(
        false,
      );
      expect(valueMatchesSchema(entry, { ...row, name: 'library/hello' })).toBe(
        false,
      );
      const withoutPath = { name: row.name, scope: row.scope };
      expect(valueMatchesSchema(entry, withoutPath)).toBe(false);
      const listed = jsonBodyOf(spec, 'GET /api/workflows', '200').example as {
        workflows: { name: string }[];
      };
      const names = listed.workflows.map((one) => one.name);
      expect(names).toEqual([...new Set(names)].sort());
    });

    it('opens a workflow by a bare name only', () => {
      const request = spec.components.schemas['OpenWorkflowRequest']!;
      expect(valueMatchesSchema(request, { name: 'hello' })).toBe(true);
      for (const name of ['library/hello', 'sub/hello', '../hello', '']) {
        expect(valueMatchesSchema(request, { name }), name).toBe(false);
      }
      expect(valueMatchesSchema(request, { name: 'hello', text: 'x' })).toBe(
        false,
      );
      const opened = spec.components.schemas['OpenedWorkflowDocument']!;
      const example = jsonBodyOf(spec, 'POST /api/workflow/open', '200')
        .example as Record<string, unknown>;
      expect(valueMatchesSchema(opened, example)).toBe(true);
      const withoutHash = Object.fromEntries(
        Object.entries(example).filter(([key]) => key !== 'hash'),
      );
      expect(valueMatchesSchema(opened, withoutHash)).toBe(false);
    });

    it('says that version 1.17.11 only adds the outputs of a stage and of its passed event', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.17\.11 only adds: a stage of a run gains `outputs`, the paths its result reported, and a `stage_state` event with the status `passed` carries the same list/,
      );
    });

    it('says that the outputs of a stage are what its result reported, and empty until it passes', () => {
      expect(words(String(schema('StageOutputs')['description']))).toMatch(
        /The list is the stage's own report, kept when the stage passed, and the server does not look at the disk when it answers\..*The list is empty until the stage passes, and for a stage that is `running`, `waiting`, `pending` or `blocked`\. A run kept from before this field was added reads as empty for every stage/,
      );
    });

    it('caps the outputs of a stage at 256 paths of 1024 bytes, and says a longer state is cut when served', () => {
      const outputs = schema('StageOutputs');
      expect(outputs['maxItems']).toBe(256);
      expect((outputs['items'] as { maxLength?: number }).maxLength).toBe(1024);
      expect(words(String(outputs['description']))).toMatch(
        /A run state that holds more than 256 paths for a stage, or a path of more than 1024 bytes \(bytes, not characters\), is cut when it is served: the first 256 paths are kept and the longer path is left out\./,
      );
      const stage = schema('RunStage');
      const passed = (outputs: string[]) => ({
        kind: 'agent',
        status: 'passed',
        outputs,
      });
      const names = (count: number) =>
        Array.from({ length: count }, (_, n) => `f${n}.md`);
      expect(valueMatchesSchema(stage, passed(names(256)))).toBe(true);
      expect(valueMatchesSchema(stage, passed(names(257)))).toBe(false);
      expect(valueMatchesSchema(stage, passed(['x'.repeat(1024)]))).toBe(true);
      expect(valueMatchesSchema(stage, passed(['x'.repeat(1025)]))).toBe(false);
    });

    it('gives every stage of a run outputs, and empty ones unless the stage passed', () => {
      const stage = schema('RunStage');
      const ok = [
        {
          kind: 'agent',
          status: 'passed',
          outputs: ['DESIGN.md', 'docs/NOTES.md'],
        },
        { kind: 'agent', status: 'running', outputs: [] },
        {
          kind: 'agent',
          status: 'blocked',
          reason: 'OUTPUT_MISSING',
          outputs: [],
        },
      ];
      const bad = [
        { kind: 'agent', status: 'passed' },
        { kind: 'agent', status: 'running', outputs: ['DESIGN.md'] },
        {
          kind: 'agent',
          status: 'blocked',
          reason: 'OUTPUT_MISSING',
          outputs: ['DESIGN.md'],
        },
        { kind: 'agent', status: 'pending', outputs: ['DESIGN.md'] },
        { kind: 'agent', status: 'passed', outputs: [1] },
      ];
      for (const value of ok) {
        expect(valueMatchesSchema(stage, value), JSON.stringify(value)).toBe(
          true,
        );
      }
      for (const value of bad) {
        expect(valueMatchesSchema(stage, value), JSON.stringify(value)).toBe(
          false,
        );
      }
    });

    it('gives a passed stage event outputs, and no other stage event', () => {
      const event = spec.components.schemas['StageStateEvent']!;
      const base = {
        seq: 4,
        run_id: '20261024-0412-a7b3c',
        at: '2026-10-24T04:12:49Z',
        type: 'stage_state',
        stage: 'write',
      };
      const ok = [
        { ...base, status: 'passed', outputs: ['DESIGN.md'] },
        { ...base, status: 'passed', outputs: [] },
        { ...base, status: 'running' },
        { ...base, status: 'blocked', reason: 'TIMEOUT' },
      ];
      const bad = [
        { ...base, status: 'passed' },
        { ...base, status: 'running', outputs: [] },
        { ...base, status: 'blocked', reason: 'TIMEOUT', outputs: [] },
      ];
      for (const value of ok) {
        expect(valueMatchesSchema(event, value), JSON.stringify(value)).toBe(
          true,
        );
      }
      for (const value of bad) {
        expect(valueMatchesSchema(event, value), JSON.stringify(value)).toBe(
          false,
        );
      }
    });

    it('gives only a blocked stage and its event a detail of at most 4096 characters', () => {
      const stage = schema('RunStage');
      const event = spec.components.schemas['StageStateEvent']!;
      const base = {
        seq: 4,
        run_id: '20261024-0412-a7b3c',
        at: '2026-10-24T04:12:49Z',
        type: 'stage_state',
        stage: 'write',
      };
      const blocked = {
        kind: 'agent',
        status: 'blocked',
        reason: 'OUTPUT_MISSING',
      };
      const detail = 'DESIGN.md: not there';
      const cases: [Schema, object, boolean][] = [
        [stage, { ...blocked, outputs: [], detail }, true],
        [stage, { ...blocked, outputs: [] }, true],
        [stage, { ...blocked, outputs: [], detail: 'x'.repeat(4096) }, true],
        [stage, { ...blocked, outputs: [], detail: 'x'.repeat(4097) }, false],
        [stage, { ...blocked, outputs: [], detail: '' }, false],
        [
          stage,
          { kind: 'agent', status: 'passed', outputs: [], detail },
          false,
        ],
        [
          stage,
          { kind: 'agent', status: 'running', outputs: [], detail },
          false,
        ],
        [event, { ...base, ...blocked, detail }, true],
        [event, { ...base, ...blocked }, true],
        [event, { ...base, status: 'passed', outputs: [], detail }, false],
        [event, { ...base, status: 'running', detail }, false],
      ];
      for (const [target, value, ok] of cases) {
        expect(valueMatchesSchema(target, value), JSON.stringify(value)).toBe(
          ok,
        );
      }
      expect(words(String(schema('StageDetail')['description']))).toMatch(
        /At most 4096 bytes \(bytes, not characters\), cut so that no character is split\..*each value that looks like a secret reads `\(not shown\)`, as in a console line\..*A run from before it was kept has none\./,
      );
    });

    it('says that version 1.17.12 only adds getRunWorkflow and the workflow_not_kept code', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.17\.12 only adds the operation `getRunWorkflow` and the error code `workflow_not_kept`: a run now keeps the exact text it started from/,
      );
    });

    it('describes getRunWorkflow as text and changed, and a run with no copy as 404 workflow_not_kept', () => {
      const schema = jsonBodyOf(spec, 'GET /api/runs/{id}/workflow', '200')
        .schema as unknown as {
        required: string[];
        properties: Record<string, { type: string }>;
      };
      expect([...schema.required].sort()).toEqual(['changed', 'text']);
      expect(schema.properties.text?.type).toBe('string');
      expect(schema.properties.changed?.type).toBe('boolean');
      const missing = jsonBodyOf(spec, 'GET /api/runs/{id}/workflow', '404');
      expect(namedExample(missing, 'workflow_not_kept').code).toBe(
        'workflow_not_kept',
      );
      expect(namedExample(missing, 'not_found').code).toBe('not_found');
    });

    it('says that changed compares with the workflow in the place the run started from', () => {
      const flat = (text: string) => text.replace(/\s+/g, ' ');
      const schema = jsonBodyOf(spec, 'GET /api/runs/{id}/workflow', '200')
        .schema as unknown as {
        properties: Record<string, { description: string }>;
      };
      const operation = (
        spec.paths['/api/runs/{id}/workflow'] as unknown as {
          get: { description: string };
        }
      ).get;
      for (const text of [
        flat(schema.properties.changed?.description ?? ''),
        flat(operation.description),
        flat(spec.info.description),
      ]) {
        expect(text).toMatch(/place the run started from/);
        expect(text).not.toMatch(/saved file of that name/);
        expect(text).not.toMatch(/folder the session serves/);
      }
      expect(flat(spec.info.description)).toMatch(
        /A run that started from a place this server does not know reads `true`/,
      );
    });

    it('says that version 1.17.13 adds the reason STOPPED and what an older program does with it', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.17\.13 adds the reason `STOPPED` to `StageReason`\. A client already treats a reason it does not know like any other blocked stage, so no call changes/,
      );
      expect(words(spec.info.description)).toMatch(
        /- `STOPPED`: the run was asked to stop while this stage ran, or before it started\. A program older than this one reads a run with this reason as unreadable and leaves out its `stage_state` event\./,
      );
    });

    it('says that version 1.17.14 adds the operation stopRun and the code not_running and that no other call changes', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.17\.14 adds the operation `stopRun` and the error code `not_running`\. A client that does not call `stopRun` is not affected, and one that sees `not_running` treats it like any other 409/,
      );
    });

    it('says in the operation text of stopRun what the run does, the order of the checks and what a 409 means', () => {
      const operation = (
        spec.paths['/api/runs/{id}/stop'] as unknown as {
          post: {
            description: string;
            responses: Record<string, { description?: string }>;
          };
        }
      ).post;
      const text = words(operation.description);
      expect(text).toMatch(
        /marks that stage `blocked` with the reason `STOPPED`, and ends the run as `halted` with `exit_code` 1\. Stages after it stay `pending`/,
      );
      expect(text).toMatch(
        /The checks come in this order: the body \(400 `bad_request`\), the run \(404 `not_found`, for a malformed id as well\), then the state of the run \(409 `not_running`\), then the holder of the workspace lock \(409 `not_running`\)/,
      );
      // The order of the checks is a paragraph of its own: without the blank line, Markdown joins it to the one before.
      expect(operation.description).toMatch(
        /for it\.\n\nThe checks come in this order/,
      );
      const accepted = words(operation.responses['202']?.description ?? '');
      expect(accepted).toMatch(
        /Allow about 12 seconds for the stage to read `blocked`/,
      );
      expect(accepted).toMatch(/a second request answers 202 too/);
      expect(accepted).toMatch(
        /When the workspace claim is busy or its record cannot be read, the request is still saved, and the run can end with another reason \(for example `SESSION_FAILED`\) if its owner is already gone/,
      );
      expect(text).toMatch(
        /An older konductor reads a state with the reason `STOPPED` as unreadable: the run leaves `listRuns` and `getRun` answers 404 for it/,
      );
      expect(words(operation.responses['409']?.description ?? '')).toMatch(
        /another run or check holds the workspace\. This is a normal answer, not a failure to show: read the run again with `getRun`/,
      );
    });

    it('says in the operation text and the 400 response of the events that a run that ended answers an after past its end', () => {
      const operation = (
        spec.paths['/api/runs/{id}/events'] as unknown as {
          get: {
            description: string;
            responses: Record<string, { description: string }>;
          };
        }
      ).get;
      expect(words(operation.description)).toMatch(
        /400 `bad_request` when it is above the last `seq` the run has given out and the run is still running; for a run that has ended it is 200 with no events, `next` equal to `after` and `finished` true when the log holds `run_finished`\)/,
      );
      expect(words(operation.responses['400']!.description)).toMatch(
        /or `after` is above the last `seq` of a run that is still running/,
      );
    });

    it('answers a create with no project folder as 409 no_project, with a fix', () => {
      const body = jsonBodyOf(spec, 'POST /api/workflows', '409');
      const example = namedExample(body, 'noProject') as {
        code: string;
        fix: string;
        error: string;
      };
      expect(example.code).toBe('no_project');
      expect(example.fix).toMatch(/Start `flow view` in a project/);
      expect(example.error).toMatch(/no project folder to write in/);
      const copy = jsonBodyOf(spec, 'POST /api/library/{name}/copy', '409');
      expect(namedExample(copy, 'noProject')).toEqual(example);
    });

    it('says in the note of version 1.17.7 how a library id travels, when an entry is ready, in what order they come, and what a copy checks first', () => {
      const description = words(spec.info.description);
      expect(description).toMatch(
        /Version 1\.17\.7 states four rules that the contract left open about the library: the `\/` of a library id is sent as `%2F`, entries come in the order of their names, an entry is ready only when the server can open and run it, and `as` is checked before the library id of a copy/,
      );
      const operation = (path: string, method: string) =>
        words(
          (spec.paths[path]?.[method] as unknown as { description: string })
            .description,
        );
      expect(operation('/api/library', 'get')).toMatch(
        /in the order of their names.*An entry is ready only when the server can open and run it.*`waits` says so/,
      );
      expect(operation('/api/library/{name}', 'get')).toMatch(
        /The `\/` of the id is sent as `%2F`. An unencoded `\/` is another path and is 404/,
      );
      expect(operation('/api/library/{name}/copy', 'post')).toMatch(
        /`as` is checked before the library id, so a bad `as` is 400 `bad_name` whatever entry it is sent to/,
      );
    });

    it('places no_project in the order of checks and says that its fix depends on the cause', () => {
      expect(words(spec.info.description)).toMatch(
        /that state begins with a session that has no project folder \(409 `no_project`\), before a name that is taken\. In `copyLibraryWorkflow`, `as` is checked before the library id/,
      );
      const error = spec.components.schemas['Error'] as unknown as {
        properties: { fix: { description: string } };
      };
      expect(words(error.properties.fix.description)).toMatch(
        /so the sentence depends on the cause/,
      );
    });

    it('leaves current_hash out of a create or a copy that finds the name taken', () => {
      for (const operation of [
        'POST /api/workflows',
        'POST /api/library/{name}/copy',
      ]) {
        const body = jsonBodyOf(spec, operation, '409');
        expect(namedExample(body, 'conflict')).not.toHaveProperty(
          'current_hash',
        );
      }
      const error = spec.components.schemas['Error'] as unknown as {
        properties: { current_hash: { description: string } };
      };
      expect(words(error.properties.current_hash.description)).toMatch(
        /`createWorkflow` and `copyLibraryWorkflow` leave it out/,
      );
    });

    it('lists a NUL character and a prompt over its cap among the causes of a 422 of a run', () => {
      const run = spec.paths['/api/run']?.['post']?.responses?.['422'];
      const text = words(
        (run as unknown as { description: string }).description,
      );
      expect(text).toMatch(
        /a value with a NUL character, a param the workflow does not declare/,
      );
      expect(text).toMatch(/or a rendered stage prompt over 102400 bytes\./);
    });

    it('says in the schema of a param value that a NUL character is refused', () => {
      const request = spec.components.schemas['RunRequest'] as unknown as {
        properties: {
          params: {
            additionalProperties: { description: string };
            properties: { goal: { description: string } };
          };
        };
      };
      const { params } = request.properties;
      expect(words(params.additionalProperties.description)).toMatch(
        /and one over the limit or with a NUL character is too/,
      );
      expect(words(params.properties.goal.description)).toMatch(
        /with no NUL character and not only white space/,
      );
    });

    it('says that version 1.17.2 defines the escape and answers INVALID_VALUE for an unknown scope', () => {
      const description = words(spec.info.description);
      expect(description).toMatch(
        /Version 1\.17\.2 adds one refusal of a file that an older engine accepted: a goal `default` longer than 2048 characters, the limit of a goal, is now `INVALID_VALUE`, where an older engine had no limit on it\. It also defines the escape for text that matches the reference pattern/,
      );
      expect(description).toMatch(
        /It is `INVALID_VALUE` at the text, and the message says how to write it as text: put a backslash before the brace/,
      );
      expect(description).not.toMatch(
        /escape for writing such text is still to come/,
      );
    });

    it('says in the note of version 1.17.2 that a NUL character in a file prompt or default is invalid', () => {
      expect(words(spec.info.description)).toMatch(
        /A NUL character in a `prompt`, in the text of a `prompt_file` or in a param `default` is `INVALID_VALUE`/,
      );
    });

    it('says in the note of version 1.17.3 that a check that ran and did not pass is deferred', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.17\.3 adds nothing either: .* That check reads `deferred`, and the stage that named it is `blocked` with the reason that says why\. Only a check that passed reads `verified`/,
      );
      const run = (
        spec.components as unknown as {
          schemas: Record<
            string,
            { properties?: Record<string, { description?: string }> }
          >;
        }
      ).schemas.Run;
      expect(words(run?.properties?.checks?.description ?? '')).toMatch(
        /A check the server has run and that passed is `verified`, and every other one is `deferred`, a check that failed included/,
      );
    });

    it('says in the note of version 1.17.4 what a run check and a done_when may hold', () => {
      const description = words(spec.info.description);
      expect(description).toMatch(
        /A `run` has at most 64 entries, each at most 4096 characters and all together at most 8192\. No entry holds a control character, a NUL character or a line break included\. The first entry, the program, is not empty and has no `\.\.` part/,
      );
      expect(description).toMatch(
        /and one with more than 64 ids is `INVALID_VALUE`/,
      );
      expect(description).toMatch(
        /Version 1\.17\.4 adds limits to what a file may hold in a `run` check and in a `done_when`, and says in words how a check runs\. A file with a `run` of more than 64 entries, or a `done_when` of more than 64 ids, was checked and saved as valid before and is refused now, but no server could run it, so no file that ran is refused/,
      );
    });

    it('says in the note of version 1.17.8 that a verify holds the lock and already_running then has no run_id', () => {
      const description = words(spec.info.description);
      expect(description).toMatch(
        /The lock is held too while `konductor flow verify` runs the checks of a finished run, for at most one hour\. Then `already_running` has no `run_id`, because no run is active/,
      );
      expect(description).toMatch(
        /Version 1\.17\.8 adds nothing a client must handle: `already_running` can come with no `run_id`, which the field already allowed, while a verify holds the lock/,
      );
      const error = (
        spec.components as unknown as {
          schemas: Record<
            string,
            { properties?: Record<string, { description?: string }> }
          >;
        }
      ).schemas.Error;
      expect(words(error?.properties?.run_id?.description ?? '')).toMatch(
        /It is left out while `konductor flow verify` holds the lock, and when the owner of the lock is not known/,
      );
    });

    it('says how a check passes and how it runs', () => {
      const description = words(spec.info.description);
      expect(description).toMatch(
        /A `file` check passes when its path is a regular file in the project: a link, a folder or a pipe at the path counts as not there/,
      );
      expect(description).toMatch(
        /It runs directly, with no shell, in the project root, with the environment of the server, and it passes when the command exits 0\. Where the system has `timeout` or `gtimeout`, the command runs under it, so the limit holds even if the server is killed\. A check may run for 10 minutes, and all the checks of one run share one hour\. A check that runs past its limit, or that would start after the hour is spent, blocks its stage with `TIMEOUT`/,
      );
      expect(description).toMatch(
        /A `done_when` is given in the view when the file has the key, even when it is empty, and so is `outputs`/,
      );
    });

    it('lists the limits of a run check and a done_when in the INVALID_VALUE row and the schemas', () => {
      const text = words(spec.info.description);
      const row = text.match(/\| `INVALID_VALUE` +\|[^|]*\|[^|]*\|/)?.[0] ?? '';
      expect(row).toMatch(
        /A `run` check is an empty list, has more than 64 entries, an entry over 4096 characters, more than 8192 characters in all, an entry that holds a control character, an empty program, or a program with a `\.\.` part\. A `done_when` names an id that is no check of `intent.accept` or has more than 64 ids/,
      );
      const schemas = (
        spec.components as unknown as {
          schemas: Record<
            string,
            {
              description?: string;
              properties?: Record<string, { description?: string }>;
              oneOf?: Array<{
                properties?: Record<string, { description?: string }>;
              }>;
            }
          >;
        }
      ).schemas;
      const run = schemas.Check?.oneOf?.[1]?.properties?.run?.description ?? '';
      expect(words(run)).toMatch(
        /an entry that holds a control character, a NUL character included, an empty first entry, a first entry with a `\.\.` part, and a list of more than 8192 characters in all/,
      );
      expect(words(run)).toMatch(/more than 64 entries/);
      const doneWhen = schemas.Stage?.properties?.done_when?.description ?? '';
      expect(words(doneWhen)).toMatch(
        /A list of more than 64 ids is `INVALID_VALUE`\. The view has this key when the file has it, even when it is empty/,
      );
      const outputs = schemas.Stage?.properties?.outputs?.description ?? '';
      expect(words(outputs)).toMatch(
        /The view has this key when the file has it, even when it is empty/,
      );
      expect(words(schemas.Check?.description ?? '')).toMatch(
        /A `file` check passes when its path is a regular file in the project, and a link, a folder or a pipe counts as not there\. A `run` check passes when its command exits 0\. It runs with no shell, in the project root, under `timeout` where there is one, for at most 10 minutes, and all the checks of a run share one hour/,
      );
    });

    it('keeps the escape out of the NOT_SUPPORTED row and puts it in the INVALID_VALUE row', () => {
      const text = words(spec.info.description);
      const row = (code: string) =>
        text.match(new RegExp(`\\| \`${code}\` +\\|[^|]*\\|[^|]*\\|`))?.[0];
      const notSupported = row('NOT_SUPPORTED_BY_THIS_BUILD');
      expect(notSupported).toBeDefined();
      expect(notSupported).not.toMatch(/escape/);
      expect(notSupported).not.toMatch(/reference whose first part/);
      const invalid = row('INVALID_VALUE');
      expect(invalid).toMatch(/needs the escape/);
      expect(invalid).toMatch(
        /A `prompt`, the text of a `prompt_file` or a param `default` holds a NUL character/,
      );
    });

    it('states the whole escape rule in the notes and in the TemplateReference schema', () => {
      const text = words(spec.info.description);
      expect(text).toMatch(
        /A run of backslashes directly before a reference-shaped match is the escape: each pair is one backslash of the text, and a backslash left over makes the braces plain text and is dropped\. A backslash anywhere else is plain text\./,
      );
      expect(text).toMatch(
        /a double-quoted YAML string writes each backslash twice\. A param value and a rendered output path are never read again for references\./,
      );
      expect(text).toMatch(/At most 20 findings are given for one prompt/);
      const schema = spec.components.schemas[
        'TemplateReference'
      ] as unknown as {
        description: string;
      };
      expect(words(schema.description)).toMatch(
        /pairs of backslashes are one backslash, and a backslash left over makes the braces plain text/,
      );
    });

    it('says that version 1.17.1 refuses a param with a NUL character and a prompt over its cap', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.17\.1 adds nothing, in the same sense as 1\.15\.1: a param value that holds a NUL character is refused with 422 `bad_params`, as a goal is, and so is a run whose rendered stage prompt is over 102400 bytes/,
      );
    });

    it('lists a value with a NUL character among the checks of the body of a run', () => {
      expect(words(spec.info.description)).toMatch(
        /a missing or empty `goal`, a value that holds a NUL character, a key that is not a param name/,
      );
    });

    it('says in the schema of the goal that it holds no NUL character', () => {
      const request = spec.components.schemas['RunRequest'] as unknown as {
        properties: {
          params: { properties: { goal: { description: string } } };
        };
      };
      expect(
        words(request.properties.params.properties.goal.description),
      ).toMatch(/at most 2048 characters, with no NUL character/);
    });

    it('keeps the major version of the document equal to api_version', () => {
      const session = jsonBodyOf(spec, 'POST /api/session', '200');
      const { api_version: apiVersion } = session.example as {
        api_version: number;
      };
      const info = (spec as unknown as { info: { version: string } }).info;
      expect(info.version).toBe('1.42.0');
      expect(Number(info.version.split('.')[0])).toBe(apiVersion);
      const xHeader = spec.components as unknown as {
        headers: { XKonductorApi: { schema: { const: string } } };
      };
      expect(xHeader.headers.XKonductorApi.schema.const).toBe(
        String(apiVersion),
      );
    });

    it('says that the changes of this version are not additions, and why', () => {
      const description = words(spec.info.description);
      expect(description).toMatch(/is not that kind of change/);
      expect(description).toMatch(/makes `format` required/);
      expect(description).toMatch(/limits `version` to a semantic version/);
      expect(description).toMatch(/drops the string form of `intent`/);
      expect(description).toMatch(/`api_version` stays 1/);
    });
  });

  describe('the session', () => {
    const words = (text: string) => text.replace(/\s+/g, ' ');
    const session = () =>
      jsonBodyOf(spec, 'POST /api/session', '200').example as {
        capabilities: string[];
        limits: Record<string, number>;
      };
    const schema = (name: string) => spec.components.schemas[name]!;
    const property = (name: string, key: string) =>
      (schema(name)['properties'] as Record<string, Schema>)[key]!;

    it('lists every operation of this document as a capability', () => {
      const ids = listOperations(spec).map(
        ({ operation }) => operation.operationId,
      );
      expect([...session().capabilities].sort()).toEqual(
        [...ids, ...FEATURES].sort(),
      );
    });

    it('names each feature it lists as a capability, and what it means', () => {
      const capabilities = property('SessionResponse', 'capabilities');
      expect(words(capabilities['description'] as string)).toMatch(
        /`startLibraryRun` means `startRun` takes the `library\/<name>` of a ready Library entry\. A client that does not find it does not offer such a run\./,
      );
      expect(words(capabilities['description'] as string)).toMatch(
        /`stageOutputIteration` means `getStageOutput` takes `iteration`\. A client that does not find it offers no choice of pass\./,
      );
    });

    it('keeps the operationId of every pinned operation', () => {
      const ids = listOperations(spec).map(
        ({ operation }) => operation.operationId,
      );
      expect(ids).toEqual(expect.arrayContaining(STABLE_OPERATION_IDS));
      expect(session().capabilities).toEqual(
        expect.arrayContaining(STABLE_OPERATION_IDS),
      );
    });

    it('says that an operationId is not renamed within a major version', () => {
      const capabilities = property('SessionResponse', 'capabilities');
      expect(words(capabilities['description'] as string)).toMatch(
        /Each `operationId` is part of the wire contract and is not renamed within an API major version/,
      );
    });

    it('accepts every operationId as a capability', () => {
      const items = property('SessionResponse', 'capabilities')['items'] as {
        pattern: string;
      };
      for (const id of STABLE_OPERATION_IDS) {
        expect(id).toMatch(new RegExp(items.pattern));
      }
    });

    it('reports the limits that the rest of the document states', () => {
      const { limits } = session();
      const runParams = property('RunRequest', 'params')[
        'properties'
      ] as Record<string, Schema>;

      expect(limits['stages']).toBe(
        property('WorkflowView', 'stages')['maxItems'],
      );
      expect(limits['outcome_chars']).toBe(
        property('Intent', 'outcome')['maxLength'],
      );
      expect(limits['prompt_chars']).toBe(
        property('Stage', 'prompt')['maxLength'],
      );
      expect(limits['goal_chars']).toBe(runParams['goal']?.['maxLength']);
      expect(property('SaveRequest', 'text')['description']).toContain(
        `at most ${limits['text_bytes']} bytes`,
      );
    });

    it('names every limit as required', () => {
      const limits = schema('SessionLimits');
      expect([...(limits['required'] as string[])].sort()).toEqual(
        Object.keys(limits['properties'] as object).sort(),
      );
    });

    it('says that version 1.2.0 only adds to the session response', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.2\.0 only adds: the session response gains `konductor_version`, `capabilities` and `limits`/,
      );
    });

    it('says that version 1.2.1 adds and removes nothing', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.2\.1 adds nothing and removes nothing/,
      );
    });
  });

  describe('the fields of a stage', () => {
    interface Field {
      key: string;
      type: string;
      required: boolean;
      min_length?: number;
      max_length?: number;
      pattern?: string;
      reserved?: string[];
      excludes?: string[];
    }
    const loaded = () => jsonBodyOf(spec, 'GET /api/workflow', '200');
    const fieldsOf = (name: string) =>
      (namedExample(loaded(), name)['stage_fields'] as { agent: Field[] })
        .agent;
    const byKey = (key: string) =>
      fieldsOf('existing').find((f) => f.key === key)!;
    const stage = () => spec.components.schemas['Stage']!;
    const stageProperty = (key: string) =>
      (stage()['properties'] as Record<string, Schema>)[key]!;

    it('are the same whether or not the root has a file', () => {
      expect(fieldsOf('new')).toEqual(fieldsOf('existing'));
    });

    it('are the keys of a stage that this version reports to a client', () => {
      expect(fieldsOf('existing').map((f) => f.key)).toEqual([
        'name',
        'agent',
        'prompt',
        'prompt_file',
        'outcome',
      ]);
    });

    it('require the keys that a stage requires', () => {
      const required = new Set(stage()['required'] as string[]);
      for (const field of fieldsOf('existing')) {
        // `agent` is required by the agent kind, and `Stage.agent` only when `kind` is `agent`.
        expect(field.required, field.key).toBe(
          required.has(field.key) || field.key === 'agent',
        );
      }
    });

    it('hold the limits and patterns that the schemas state', () => {
      const name = spec.components.schemas['Name']!;
      const stageName = spec.components.schemas['StageName']!;
      const reserved = (
        (stageName['allOf'] as Schema[])[1]!['not'] as { enum: string[] }
      ).enum;
      expect(byKey('name').pattern).toBe(name['pattern']);
      expect(byKey('name').reserved).toEqual(reserved);
      expect(byKey('agent').pattern).toBe(name['pattern']);
      expect(byKey('prompt').min_length).toBe(
        stageProperty('prompt')['minLength'],
      );
      expect(byKey('prompt').max_length).toBe(
        stageProperty('prompt')['maxLength'],
      );
      expect(byKey('prompt_file').pattern).toBe(
        spec.components.schemas['Path']!['pattern'],
      );
      expect(byKey('outcome').min_length).toBe(
        stageProperty('outcome')['minLength'],
      );
      expect(byKey('outcome').max_length).toBe(
        stageProperty('outcome')['maxLength'],
      );
      expect(byKey('outcome').pattern).toBe(
        stageProperty('outcome')['pattern'],
      );
      for (const key of ['name', 'agent']) {
        expect(byKey(key).max_length, key).toBe(64);
        expect('a'.repeat(64)).toMatch(new RegExp(byKey(key).pattern!));
        expect('a'.repeat(65)).not.toMatch(new RegExp(byKey(key).pattern!));
      }
    });

    it('say that prompt and prompt_file exclude each other', () => {
      expect(byKey('prompt').excludes).toEqual(['prompt_file']);
      expect(byKey('prompt_file').excludes).toEqual(['prompt']);
    });
  });

  describe('the agents', () => {
    it('lists the agents in the order of their ids, each once', () => {
      const { agents } = jsonBodyOf(spec, 'GET /api/agents', '200').example as {
        agents: { id: string }[];
      };
      const ids = agents.map((agent) => agent.id);
      expect(ids.length).toBeGreaterThan(0);
      expect(ids).toEqual([...new Set(ids)].sort());
    });
  });

  describe('the events of a run', () => {
    interface Event {
      seq: number;
      run_id: string;
      type: string;
      stage?: string;
      status?: string;
      reason?: string;
      outputs?: string[];
      exit_code?: number;
    }
    interface Page {
      events: Event[];
      next: number;
      finished: boolean;
    }
    const words = (text: string) => text.replace(/\s+/g, ' ');
    const answers = () => jsonBodyOf(spec, 'GET /api/runs/{id}/events', '200');
    const page = (name: string) =>
      namedExample(answers(), name) as unknown as Page;
    const pages = () =>
      Object.keys(answers().examples ?? {}).map((name): [string, Page] => [
        name,
        page(name),
      ]);

    it('has events in the order of seq, of one run, with next after the last', () => {
      for (const [name, { events, next }] of pages()) {
        const seqs = events.map((event) => event.seq);
        expect(seqs, name).toEqual([...seqs].sort((a, b) => a - b));
        expect(new Set(events.map((e) => e.run_id)).size, name).toBeLessThan(2);
        if (events.length > 0) expect(next, name).toBe(seqs.at(-1));
      }
    });

    it('says a run is finished exactly when its run_finished has been read', () => {
      for (const [name, { events, finished }] of pages()) {
        if (events.some((e) => e.type === 'run_finished')) {
          expect(finished, name).toBe(true);
          expect(events.at(-1)?.type, name).toBe('run_finished');
        }
      }
      expect(page('running').finished).toBe(false);
    });

    it('has no console line for a run read after the grace period, so a seq can be skipped', () => {
      const { events } = page('halted');
      expect(events.some((e) => e.type === 'console')).toBe(false);
      const seqs = events.map((e) => e.seq);
      expect(seqs.at(-1)! - seqs[0]! + 1).toBeGreaterThan(seqs.length);
    });

    it('gives the state of the run when its state events are applied in order', () => {
      const run = (
        jsonBodyOf(spec, 'GET /api/runs/{id}', '200').examples!['halted']!
          .value as { run: Record<string, unknown> }
      ).run;
      const stages: Record<
        string,
        Record<string, unknown>
      > = Object.fromEntries(
        (run['order'] as string[]).map((name) => [
          name,
          { kind: 'agent', status: 'pending', outputs: [] },
        ]),
      );
      let status = 'running';
      let exitCode: number | null = null;
      for (const event of page('halted').events) {
        if (event.type === 'stage_state') {
          const { status: state, reason, outputs = [] } = event;
          // An event has no `kind`: a client reads it from the workflow, and these runs have agent stages only.
          stages[event.stage!] = reason
            ? { kind: 'agent', status: state!, reason, outputs }
            : { kind: 'agent', status: state!, outputs };
        } else if (event.type === 'run_finished') {
          status = event.status!;
          exitCode = event.exit_code!;
        }
      }
      expect(stages).toEqual(run['stages']);
      expect(status).toBe(run['status']);
      expect(exitCode).toBe(run['exit_code']);
    });

    it('keeps console lines live only, within 8192 bytes, and waits at most 25 seconds', () => {
      const text = words(spec.info.description);
      expect(text).toMatch(/A console line is live only/);
      expect(text).toMatch(/at most 8192 bytes of UTF-8/);
      expect(text).toMatch(/stores them nowhere/);
      expect(text).toMatch(
        /for up to 60 seconds after its `run_finished`, then drops them/,
      );
      expect(text).toMatch(
        /a client that was following the run gets every line before `run_finished`/,
      );
      expect(text).toMatch(/at most 25 seconds/);
      const wait = spec.paths['/api/runs/{id}/events']![
        'get'
      ]!.parameters!.find((p) => p.name === 'wait');
      expect(wait?.schema?.['maximum']).toBe(25);
    });

    it('says what a server does with an early answer, a page, the keep time and the redaction', () => {
      const text = words(spec.info.description);
      expect(text).toMatch(/\*\*Run events, as a server does them\.\*\*/);
      expect(text).toMatch(
        /An answer can come before `wait` seconds are up with no events and `finished` false: when the server limits the calls that wait, when the client has gone, or when the server is stopping/,
      );
      expect(text).toMatch(
        /A client waits at least 1 second before it calls again after such an answer/,
      );
      expect(text).toMatch(
        /An answer holds about 1 MiB of event text at most and at least one event, `next` is the `seq` of the last event in it, and `finished` is false until an answer reaches `run_finished`/,
      );
      expect(text).toMatch(
        /A server keeps the console lines of at most 4 finished runs, so a line can be gone before the 60 seconds are up/,
      );
      expect(text).toMatch(
        /The 60 seconds are counted on the server's own clock from when it saw the run end, and not from the `at` of `run_finished`/,
      );
      expect(text).toMatch(
        /A part of a line that may be a credential is replaced by `\(not shown\)`\. That holds for a token of 20 or more letters, digits and `\+ \/ _ -` that holds a digit and a letter, even when it is an id or a git hash, and for a token with a `\/` only when it also mixes upper case, lower case and a digit/,
      );
    });

    it('says how a server answers an after past the end of a finished run and a log that is behind its state', () => {
      const text = words(spec.info.description);
      expect(text).toMatch(
        /An `after` above the last `seq` of a run that has ended gets 200 with no events, `next` equal to `after` and `finished` true when the log holds `run_finished`\. The 400 `bad_request` stays for a run that is still running/,
      );
      expect(text).toMatch(
        /A run that has ended whose log is behind its state is answered at once with no events and `finished` false, for as long as another run holds the workspace lock and for as long as the run folder cannot be written, because the server completes the log only when it holds that lock and can write\. A run made before the log existed starts in this state\. A client that sees no end in such a run asks `getRun`, whose `status` says that the run has ended/,
      );
      expect(text).toMatch(
        /It also adds two departures of a server from the operation text of `getRunEvents` to the paragraph "Run events, as a server does them"/,
      );
    });

    it('refuses a stage event that moves a stage to pending', () => {
      const event = spec.components.schemas['StageStateEvent']!;
      const valid = {
        seq: 1,
        run_id: '20261024-0412-a7b3c',
        at: '2026-10-24T04:12:05Z',
        type: 'stage_state',
        stage: 'write',
        status: 'running',
      };
      expect(valueMatchesSchema(event, valid)).toBe(true);
      expect(valueMatchesSchema(event, { ...valid, status: 'pending' })).toBe(
        false,
      );
    });

    describe('an event of a later type', () => {
      const runEvent = () => spec.components.schemas['RunEvent']!;
      const common = {
        seq: 7,
        run_id: '20261024-0412-a7b3c',
        at: '2026-10-24T04:12:05Z',
      };

      it('matches a run event, so a client can skip it', () => {
        const later = { ...common, type: 'stage_note', stage: 'write' };
        expect(valueMatchesSchema(runEvent(), later)).toBe(true);
      });

      it('still needs the common fields', () => {
        const noSeq = {
          run_id: common.run_id,
          at: common.at,
          type: 'stage_note',
        };
        expect(valueMatchesSchema(runEvent(), noSeq)).toBe(false);
      });

      it('does not let a known type with a bad shape through', () => {
        const badStage = {
          ...common,
          type: 'stage_state',
          stage: 'write',
          status: 'pending',
        };
        const badConsole = {
          ...common,
          type: 'console',
          stage: 'write',
          n: 0,
          text: 'x',
        };
        const badFinish = {
          ...common,
          type: 'run_finished',
          status: 'running',
          exit_code: 0,
        };
        for (const event of [badStage, badConsole, badFinish]) {
          expect(valueMatchesSchema(runEvent(), event), event.type).toBe(false);
        }
      });

      it('says a server of this version sends only the four known types', () => {
        expect(words(runEvent()['description'] as string)).toMatch(
          /A server of this version sends only the four known types/,
        );
      });

      it('takes a loop_repeat event and refuses one with no entry', () => {
        const repeat = {
          ...common,
          type: 'loop_repeat',
          entry: 'write',
          tail: 'review',
          iteration: 2,
          reason: 'CHECK_FAILED',
        };
        expect(valueMatchesSchema(runEvent(), repeat)).toBe(true);
        const noEntry: Record<string, unknown> = { ...repeat };
        delete noEntry['entry'];
        expect(valueMatchesSchema(runEvent(), noEntry)).toBe(false);
        expect(
          valueMatchesSchema(runEvent(), { ...repeat, iteration: 1 }),
        ).toBe(false);
      });
    });

    it('says that version 1.6.3 keeps console lines for a grace period', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.6\.3 adds nothing: a finished run keeps its console lines for 60 seconds/,
      );
    });

    it('says that version 1.6.2 adds a branch for a later event type', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.6\.2 adds nothing: a run event gains a branch for a type that a later version adds/,
      );
    });

    it('says that version 1.6.1 only narrows the status of a stage event', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.6\.1 adds nothing: the `status` of a `stage_state` event gets its own enum without `pending`/,
      );
    });

    it('says that version 1.6.0 only adds the events of a run', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.6\.0 only adds: the operation `getRunEvents`/,
      );
    });
  });

  describe('the history of runs', () => {
    const words = (text: string) => text.replace(/\s+/g, ' ');
    const rows = () =>
      (
        jsonBodyOf(spec, 'GET /api/runs', '200').example as {
          runs: { started_at: string; status: string }[];
        }
      ).runs;

    it('lists the newest run first', () => {
      const starts = rows().map((row) => row.started_at);
      expect(starts.length).toBeGreaterThan(1);
      expect(starts).toEqual([...starts].sort().reverse());
    });

    it('has at most one active run, the newest', () => {
      const active = rows().filter((row) => row.status === 'running');
      expect(active.length).toBeLessThan(2);
      if (active.length === 1) expect(rows()[0]).toBe(active[0]);
    });

    it('caps the list at the largest limit', () => {
      const limit = spec.paths['/api/runs']!['get']!.parameters!.find(
        (p) => p.name === 'limit',
      );
      expect(limit?.schema?.['maximum']).toBe(200);
      const list = spec.components.schemas['RunList']!['properties'] as Record<
        string,
        Schema
      >;
      expect(list['runs']!['maxItems']).toBe(200);
    });

    it('caps the goal of a run at the goal limit of the session', () => {
      const summary = spec.components.schemas['RunSummary']![
        'properties'
      ] as Record<string, Schema>;
      const session = jsonBodyOf(spec, 'POST /api/session', '200').example as {
        limits: { goal_chars: number };
      };
      expect(summary['goal']!['maxLength']).toBe(session.limits.goal_chars);
      expect(words(summary['goal']!['description'] as string)).toMatch(
        /never writes it to a log/,
      );
      expect(spec.components.schemas['RunSummary']!['required']).toContain(
        'goal_truncated',
      );
    });

    it('gives a run its whole goal, uncut and possibly empty, and never logged', () => {
      const run = spec.components.schemas['Run']!;
      expect(run['required']).toContain('goal');
      const goal = (run['properties'] as Record<string, Schema>)['goal']!;
      expect(goal['maxLength']).toBeUndefined();
      expect(goal['minLength']).toBeUndefined();
      expect(valueMatchesSchema(goal, '')).toBe(true);
      expect(valueMatchesSchema(goal, 'x'.repeat(5000))).toBe(true);
      expect(words(goal['description'] as string)).toMatch(
        /It is not cut.*empty for a run that used an empty default goal, and for a run from before the goal was kept or whose goal could not be read\. The server never writes it to a log\./,
      );
    });

    it('gives a run its params as an optional map of param names to whole strings, never logged', () => {
      const run = spec.components.schemas['Run']!;
      expect(run['required']).not.toContain('params');
      const params = (run['properties'] as Record<string, Schema>)['params']!;
      expect(valueMatchesSchema(params, { goal: 'g', pr_url: '' })).toBe(true);
      expect(valueMatchesSchema(params, { goal: 'x'.repeat(70_000) })).toBe(
        true,
      );
      expect(valueMatchesSchema(params, { goal: 5 })).toBe(false);
      expect(valueMatchesSchema(params, { 'Bad Name': 'x' })).toBe(false);
      expect(words(params['description'] as string)).toMatch(
        /Only `GET \/api\/runs\/\{id\}` gives it.*absent for a run from before params were kept.*never writes it to a log\./,
      );
      const summary = spec.components.schemas['RunSummary']!;
      expect(
        (summary['properties'] as Record<string, Schema>)['params'],
      ).toBeUndefined();
    });

    it('accepts an empty goal in a run of the list', () => {
      const summary = spec.components.schemas['RunSummary']!;
      const row = {
        run_id: '20261024-0412-a7b3c',
        started_at: '2026-10-24T04:12:05Z',
        finished_at: null,
        harness: 'kiro-cli',
        status: 'running',
        goal: '',
        goal_truncated: false,
      };
      expect(valueMatchesSchema(summary, row)).toBe(true);
    });

    it('gives each run of the list its finished_at and harness, as getRun does', () => {
      const summary = spec.components.schemas['RunSummary']!;
      const run = spec.components.schemas['Run']!;
      expect(summary['required']).toEqual(
        expect.arrayContaining(['finished_at', 'harness']),
      );
      const row = {
        run_id: '20261024-0412-a7b3c',
        started_at: '2026-10-24T04:12:05Z',
        finished_at: '2026-10-24T04:12:49Z',
        harness: 'kiro-cli',
        status: 'halted',
        goal: 'Add a greeting',
        goal_truncated: false,
      };
      expect(valueMatchesSchema(summary, row)).toBe(true);
      const without = (key: string) =>
        Object.fromEntries(
          Object.entries(row).filter(([name]) => name !== key),
        );
      expect(valueMatchesSchema(summary, without('finished_at'))).toBe(false);
      expect(valueMatchesSchema(summary, without('harness'))).toBe(false);
      expect(valueMatchesSchema(summary, { ...row, harness: 'other' })).toBe(
        false,
      );
      const props = (schema: Schema) =>
        schema['properties'] as Record<string, Schema>;
      expect(props(summary)['finished_at']!['oneOf']).toEqual(
        props(run)['finished_at']!['oneOf'],
      );
      expect(props(summary)['harness']).toEqual(props(run)['harness']);
    });

    it('lists runs of the root only, and says how a client learns another run', () => {
      const description = words(
        spec.paths['/api/runs']!['get']!.description as string,
      );
      expect(description).toMatch(
        /A run of another workflow in the same workspace is not listed, even though `GET \/api\/runs\/\{id\}` can read it/,
      );
      expect(description).toMatch(/409 `already_running`/);
      expect(description).not.toMatch(/every run that/);
    });

    it('says it reads the keys of slices 1, 2, 3a, 4 and 5', () => {
      expect(words(spec.info.description)).toContain(
        'This version reads the keys of slices 1, 2, 3a, 4 and 5.',
      );
    });

    it('says what this version adds, and that it adds only', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.10\.0 only adds, in the same sense: it reads the keys of the checks, `intent\.accept\[\]\.run` and `stages\[\]\.done_when`, and a run gains `checks`/,
      );
    });

    it('says what a check of each kind means and when its declaration is wrong', () => {
      const description = words(spec.info.description);
      expect(description).toMatch(
        /A `run` check is a command and its arguments as a list of strings, with at least one entry\. It runs directly, with no shell, in the project root/,
      );
      expect(description).toMatch(
        /An id that is no check of `intent\.accept` is `INVALID_VALUE` at the entry/,
      );
      expect(description).toMatch(
        /A string as a `run` check is `WRONG_TYPE`, because `run` is a list of strings/,
      );
    });

    it('gives a param other than the goal its own, larger limit', () => {
      const description = words(spec.info.description);
      expect(description).toContain(
        'a `goal` is at most 2048 characters, and every other param of a run is at most 65536 characters (64 KiB for ASCII text)',
      );
      const run = spec.paths['/api/run']?.['post']?.responses?.['422'];
      const text = words(
        (run as unknown as { description: string }).description,
      );
      expect(text).toMatch(
        /a `goal` over 2048 characters or another value over 65536, a value with a NUL character, a param the workflow does not declare, a param it declares as `required`/,
      );
    });

    it('holds the default of the goal to the limit of a goal', () => {
      const row = JSON.stringify(spec);
      expect(row).toMatch(
        /A param's `default` is over 65536 characters, or the goal's `default` is over 2048, the limit of a goal, so that a file whose default goal no run could take is refused where it is written/,
      );
    });

    it('says that version 1.9.0 reads the keys that carry data between stages', () => {
      expect(spec.info.description).toMatch(
        /Version 1\.9\.0 only\s+adds, in the sense the rule means: it reads the keys that carry data\s+between stages, `stages\[\]\.outputs` and the params other than `goal`, and\s+it gives a reference in a `prompt` its meaning/,
      );
    });

    it('says that version 1.8.3 changes wording only, about which runs are listed', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.8\.3 changes wording only: it says that `GET \/api\/runs` lists the runs of the root workflow/,
      );
    });

    it('says that version 1.8.2 takes in the console grace period of 1.6.3', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.8\.2 adds nothing: it takes in the change of 1\.6\.3/,
      );
    });

    it('says that version 1.8.1 lets the goal of a run in the list be empty', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.8\.1 adds nothing: the `goal` of a run in that list may be empty/,
      );
    });

    it('says that version 1.8.0 only adds goal_truncated', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.8\.0 only adds: a run in that list gains `goal_truncated`/,
      );
    });

    it('says that version 1.7.0 only adds the history of runs', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.7\.0 only adds: the operation `listRuns`/,
      );
    });
  });

  describe('a run', () => {
    const schema = (name: string) => spec.components.schemas[name]!;
    const words = (text: string) => text.replace(/\s+/g, ' ');
    const REASONS = [
      'RESULT_MISSING',
      'RESULT_INVALID',
      'RESULT_FAILURE',
      'SESSION_FAILED',
      'TIMEOUT',
      'OUTPUT_MISSING',
      'OUTPUT_UNCHANGED',
      'CHECK_FAILED',
      'STOPPED',
      'LOOP_EXHAUSTED',
      'REJECTED',
      'NEEDS_PERSON',
    ];

    it('gives a stage of a loop body its pass and its earlier passes', () => {
      const stage = {
        kind: 'agent',
        status: 'running',
        outputs: [],
        iteration: 2,
        passes: [
          {
            iteration: 1,
            status: 'blocked',
            reason: 'CHECK_FAILED',
            detail: null,
          },
        ],
      };
      expect(valueMatchesSchema(schema('RunStage'), stage)).toBe(true);
      const passedWithReason = {
        ...stage,
        passes: [
          { iteration: 1, status: 'passed', reason: 'TIMEOUT', detail: null },
        ],
      };
      expect(valueMatchesSchema(schema('RunStage'), passedWithReason)).toBe(
        false,
      );
      const blockedWithNone = {
        ...stage,
        passes: [
          { iteration: 1, status: 'blocked', reason: null, detail: null },
        ],
      };
      expect(valueMatchesSchema(schema('RunStage'), blockedWithNone)).toBe(
        false,
      );
      expect(
        valueMatchesSchema(schema('RunStage'), { ...stage, iteration: 21 }),
      ).toBe(false);
    });

    it('says that a halted run has at least one blocked stage', () => {
      expect(words(schema('Run')['description'] as string)).toMatch(
        /A `halted` run has at least one stage `blocked` and `exit_code` above 0\. Only a run with a tail `blocked` with `LOOP_EXHAUSTED` has more than one\./,
      );
    });

    it('says that version 1.40.0 only adds loops', () => {
      const description = words(spec.info.description);
      expect(description).toMatch(
        /Version 1\.40\.0 only adds loops \(see \*\*Loops\*\*\), which a build reads only at slice 4/,
      );
      expect(description).toMatch(
        /Versions are not mixed on one workspace while a run that repeated exists\./,
      );
      expect(description.indexOf('Version 1.40.0')).toBeGreaterThan(
        description.indexOf('Version 1.39.0'),
      );
    });

    it('says that version 1.41.0 only adds human gates', () => {
      const description = words(spec.info.description);
      expect(description).toMatch(
        /Version 1\.41\.0 only adds human gates \(see \*\*Human gates\*\*\), which a build reads only at slice 5/,
      );
      expect(description).toMatch(
        /Versions are not mixed on one workspace while a run holds any of them\./,
      );
      expect(description.indexOf('Version 1.41.0')).toBeGreaterThan(
        description.indexOf('Version 1.40.1'),
      );
      expect(description).toMatch(
        /Version 1\.41\.1 changes descriptions only: the server of this version reads the gate keys of slice 5/,
      );
    });

    it('says that version 1.42.0 only adds the with rows, the four USES_ codes and the uses cases of slice 7', () => {
      const description = words(spec.info.description);
      expect(description).toMatch(
        /Version 1\.41\.1 changes descriptions only[^]*Version 1\.42\.0 only adds the key-table rows `stages\[\]\.with` and `stages\[\]\.with\.<name>` of slice 7, which a build reads only at slice 7, the diagnostic codes `USES_TARGET_MISSING`, `USES_TARGET_INVALID`, `USES_CYCLE` and `USES_TOO_DEEP`, and the cases of a `uses` stage and of `with` in the rows of `WRONG_TYPE`, `INVALID_NAME`, `INVALID_VALUE` and `LOOP_TOO_LONG`, and says that a gate counts 0 in the sum of `LOOP_TOO_LONG`, as it has since 1\.41\.0\. A client that sends no `uses` or `with` key gets the same answers\./,
      );
    });

    it('has the waiting status of a run and of a stage, and the two gate reasons', () => {
      expect(schema('StageStatus')['enum']).toContain('waiting');
      expect(schema('RunStatus')['enum']).toContain('waiting');
      expect(schema('StageReason')['enum']).toEqual(
        expect.arrayContaining(['REJECTED', 'NEEDS_PERSON']),
      );
    });

    it('gives a waiting stage the fields that its form draws from', () => {
      const waiting = {
        kind: 'human_input',
        status: 'waiting',
        outputs: [],
        wait_ends_at: '2026-10-24T05:12:41Z',
        answer_open: true,
        instruction: 'Which part should it touch?',
        outcome: 'The scope is known.',
        questions: [{ name: 'area', path: 'SCOPE.md' }],
      };
      expect(valueMatchesSchema(schema('RunStage'), waiting)).toBe(true);
      const review = {
        ...waiting,
        kind: 'human_review',
        questions: undefined,
        note_path: 'NOTE.md',
      };
      expect(valueMatchesSchema(schema('RunStage'), review)).toBe(true);
      expect(
        valueMatchesSchema(schema('RunStage'), { ...waiting, questions: [] }),
      ).toBe(false);
      expect(
        valueMatchesSchema(schema('RunStage'), { ...waiting, kind: 'gate' }),
      ).toBe(false);
      // Only a blocked stage has a reason.
      expect(
        valueMatchesSchema(schema('RunStage'), {
          ...waiting,
          reason: 'REJECTED',
        }),
      ).toBe(false);
      expect(
        valueMatchesSchema(schema('RunStage'), {
          kind: 'human_review',
          status: 'blocked',
          reason: 'REJECTED',
          outputs: [],
        }),
      ).toBe(true);
    });

    it('requires agent on an agent stage and refuses it on a gate', () => {
      const stage = schema('Stage');
      const range = { line: 1, end_line: 2 };
      const agent = {
        name: 'write',
        kind: 'agent',
        agent: 'k-developer',
        range,
      };
      const review = {
        name: 'approve',
        kind: 'human_review',
        human_review: 'Read it.',
        range,
      };
      expect(valueMatchesSchema(stage, agent)).toBe(true);
      expect(valueMatchesSchema(stage, review)).toBe(true);
      // A gate has its instruction under the key of its kind, and no other.
      const without: Record<string, unknown> = { ...review };
      delete without['human_review'];
      expect(valueMatchesSchema(stage, without)).toBe(false);
      expect(
        valueMatchesSchema(stage, { ...review, human_input: 'Tell me.' }),
      ).toBe(false);
      expect(
        valueMatchesSchema(stage, {
          ...review,
          kind: 'human_input',
          human_input: 'Tell me.',
          human_review: undefined,
        }),
      ).toBe(true);
      expect(valueMatchesSchema(stage, { ...agent, agent: undefined })).toBe(
        false,
      );
      expect(
        valueMatchesSchema(stage, { ...review, agent: 'k-developer' }),
      ).toBe(false);
    });

    it('names a question by an output name', () => {
      const question = schema('GateQuestion');
      expect(valueMatchesSchema(question, { name: 'area', path: 'A.md' })).toBe(
        true,
      );
      expect(valueMatchesSchema(question, { name: '1st', path: 'A.md' })).toBe(
        false,
      );
    });

    it('amends the passages on loops and on the replay of events', () => {
      const description = words(spec.info.description);
      expect(description).toMatch(
        /or with `REJECTED`, when the tail is a `human_review` that a person rejected/,
      );
      expect(description).toMatch(
        /`stage_state` when a stage moves to `running`, `waiting`, `passed` or `blocked`/,
      );
      expect(description).toMatch(
        /A `waiting` event makes the stage `waiting` and the run `waiting`/,
      );
      expect(description).toMatch(
        /A replay adds a missing `waiting` event only for a stage that has a `wait_ends_at`, and never for an earlier pass\./,
      );
      expect(words(schema('LoopRepeatEvent')['description'] as string)).toMatch(
        /until its next `running` or `waiting` event/,
      );
    });

    it('holds a waiting run to a live run: no end and no exit code', () => {
      const run = {
        run_id: '20261024-0412-a7b3c',
        workflow: 'hello',
        harness: 'kiro-cli',
        goal: 'Say hello',
        status: 'waiting',
        started_at: '2026-10-24T04:12:05Z',
        finished_at: null,
        exit_code: null,
        order: ['approve'],
        stages: {
          approve: {
            kind: 'human_review',
            status: 'waiting',
            outputs: [],
            wait_ends_at: '2026-10-24T05:12:05Z',
            answer_open: true,
            instruction: 'Read it.',
          },
        },
        checks: {},
      };
      expect(valueMatchesSchema(schema('Run'), run)).toBe(true);
      expect(
        valueMatchesSchema(schema('Run'), {
          ...run,
          finished_at: '2026-10-24T05:12:05Z',
        }),
      ).toBe(false);
      expect(valueMatchesSchema(schema('Run'), { ...run, exit_code: 1 })).toBe(
        false,
      );
    });

    it('requires wait_ends_at on a waiting event and on no other', () => {
      const event = schema('StageStateEvent');
      const waiting = {
        seq: 3,
        run_id: '20261024-0412-a7b3c',
        at: '2026-10-24T04:12:08Z',
        type: 'stage_state',
        stage: 'approve',
        status: 'waiting',
        wait_ends_at: '2026-10-24T05:12:08Z',
      };
      expect(valueMatchesSchema(event, waiting)).toBe(true);
      const without: Record<string, unknown> = { ...waiting };
      delete without['wait_ends_at'];
      expect(valueMatchesSchema(event, without)).toBe(false);
      expect(valueMatchesSchema(event, { ...waiting, status: 'running' })).toBe(
        false,
      );
    });

    it('keeps the fields of a waiting stage to their kind', () => {
      const stage = schema('RunStage');
      const form = {
        status: 'waiting',
        outputs: [],
        wait_ends_at: '2026-10-24T05:12:41Z',
        answer_open: true,
        instruction: 'Read it.',
      };
      const review = { ...form, kind: 'human_review' };
      expect(valueMatchesSchema(stage, review)).toBe(true);
      expect(
        valueMatchesSchema(stage, {
          ...review,
          questions: [{ name: 'a', path: 'A.md' }],
        }),
      ).toBe(false);
      expect(
        valueMatchesSchema(stage, {
          ...form,
          kind: 'human_input',
          questions: [{ name: 'a', path: 'A.md' }],
          note_path: 'NOTE.md',
        }),
      ).toBe(false);
      // The outcome is a field of the form, so a stage that is not waiting has none.
      expect(
        valueMatchesSchema(stage, {
          kind: 'human_review',
          status: 'passed',
          outputs: [],
          outcome: 'Read.',
        }),
      ).toBe(false);
    });

    it('requires the form fields on a waiting stage and keeps them off any other', () => {
      const stage = schema('RunStage');
      const review = {
        kind: 'human_review',
        status: 'waiting',
        outputs: [],
        wait_ends_at: '2026-10-24T05:12:41Z',
        answer_open: true,
        instruction: 'Read it.',
      };
      expect(valueMatchesSchema(stage, review)).toBe(true);
      for (const missing of ['wait_ends_at', 'answer_open', 'instruction']) {
        const without: Record<string, unknown> = { ...review };
        delete without[missing];
        expect(valueMatchesSchema(stage, without), missing).toBe(false);
      }
      const input = { ...review, kind: 'human_input' };
      expect(valueMatchesSchema(stage, input)).toBe(false);
      expect(
        valueMatchesSchema(stage, {
          ...input,
          questions: [{ name: 'area', path: 'SCOPE.md' }],
        }),
      ).toBe(true);
      const passed = {
        kind: 'human_review',
        status: 'passed',
        outputs: [],
        wait_ends_at: '2026-10-24T05:12:41Z',
      };
      expect(valueMatchesSchema(stage, passed)).toBe(true);
      expect(valueMatchesSchema(stage, { ...passed, answer_open: true })).toBe(
        false,
      );
      expect(
        valueMatchesSchema(stage, { ...passed, instruction: 'Read it.' }),
      ).toBe(false);
    });

    it('takes a review or an input as the body of answerStage, and nothing else', () => {
      const request = schema('StageAnswerRequest');
      expect(valueMatchesSchema(request, { decision: 'approve' })).toBe(true);
      expect(
        valueMatchesSchema(request, { decision: 'reject', note: 'Fix it.' }),
      ).toBe(true);
      expect(valueMatchesSchema(request, { answers: { area: 'cli' } })).toBe(
        true,
      );
      expect(valueMatchesSchema(request, {})).toBe(false);
      expect(
        valueMatchesSchema(request, { decision: 'approve', answers: {} }),
      ).toBe(false);
      expect(valueMatchesSchema(request, { decision: 'approve', x: 1 })).toBe(
        false,
      );
      // The rules of the answer are 422, so the schema holds shape and types only.
      expect(valueMatchesSchema(request, { answers: {} })).toBe(true);
      expect(valueMatchesSchema(request, { decision: 'maybe' })).toBe(true);
      expect(valueMatchesSchema(request, { answers: { area: 1 } })).toBe(false);
    });

    it('answers a gate with 409 not_waiting and 422 bad_answer, and lists the operation', () => {
      const operation = spec.paths['/api/runs/{id}/stages/{stage}/answer']![
        'post'
      ] as { operationId: string; responses: Record<string, unknown> };
      expect(operation.operationId).toBe('answerStage');
      expect(Object.keys(operation.responses)).toEqual(
        expect.arrayContaining(['200', '400', '403', '404', '409', '422']),
      );
      expect(
        words(
          String(
            spec.paths['/api/runs/{id}/stages/{stage}/answer']!['post'] &&
              (operation as unknown as { description: string }).description,
          ),
        ),
      ).toMatch(
        /If a stop, or the end of the owner, comes first, the stage has stopped waiting and the answer is 409 `not_waiting`, which has that one meaning\./,
      );
    });

    it('says what a gate is read from when the kept copy is gone, and refuses an answer it cannot check', () => {
      const description = words(spec.info.description);
      expect(description).toMatch(
        /only when the bytes it reads from that file hash to the same `workflow_hash`/,
      );
      expect(description).toMatch(
        /a stage that waits has the kind `unknown`, `answer_open` false and no form field/,
      );
      const answer = words(
        String(
          (
            spec.paths['/api/runs/{id}/stages/{stage}/answer']!['post'] as {
              description: string;
            }
          ).description,
        ),
      );
      expect(answer).toMatch(/409 `gate_unverified`/);
      // The rules of a stage of the kind unknown, checked against the schema itself.
      const stage = spec.components.schemas['RunStage']!;
      const waiting = {
        kind: 'unknown',
        status: 'waiting',
        outputs: [],
        wait_ends_at: '2026-10-24T05:12:05Z',
        answer_open: false,
      };
      expect(valueMatchesSchema(stage, waiting)).toBe(true);
      expect(valueMatchesSchema(stage, { ...waiting, answer_open: true })).toBe(
        false,
      );
      expect(
        valueMatchesSchema(stage, { ...waiting, instruction: 'Look at it.' }),
      ).toBe(false);
      expect(valueMatchesSchema(stage, { ...waiting, status: 'passed' })).toBe(
        false,
      );
      const review = {
        ...waiting,
        kind: 'human_review',
        instruction: 'Look at it.',
      };
      expect(valueMatchesSchema(stage, review)).toBe(true);
      const noInstruction = Object.fromEntries(
        Object.entries(review).filter(([key]) => key !== 'instruction'),
      );
      expect(valueMatchesSchema(stage, noInstruction)).toBe(false);
      const kind = spec.components.schemas['RunStage']!['properties'] as {
        kind: { oneOf: { const?: string }[] };
      };
      expect(kind.kind.oneOf.map((one) => one.const)).toContain('unknown');
    });

    it('lists the gate keys as keys of slice 5 and does not reserve them', () => {
      const text = String(spec.info.description);
      expect(text).toMatch(/\| `stages\[\]\.human_review`\s*\|[^\n]*\| 5\s*\|/);
      expect(text).toMatch(/\| `stages\[\]\.human_input`\s*\|[^\n]*\| 5\s*\|/);
      expect(text).not.toMatch(/\| 5\s*\| the stage kinds/);
    });

    it('amends the passages that a gate changes', () => {
      const description = words(spec.info.description);
      expect(description).toMatch(
        /a stage is `passed` before the one that is `running`, `waiting` or `blocked`/,
      );
      expect(description).toMatch(
        /If the owner stops while a run is `running` or `waiting`/,
      );
      expect(description).toMatch(
        /`stopRun` and `resumeRun` read `waiting` as `running`/,
      );
    });

    it('takes iteration on getStageOutput, from 1 to 20', () => {
      const operation = spec.paths['/api/runs/{id}/stages/{stage}/output']![
        'get'
      ] as {
        parameters: { name: string; schema: Schema }[];
      };
      const iteration = operation.parameters.find(
        (p) => p.name === 'iteration',
      );
      expect(iteration?.schema).toEqual({
        type: 'integer',
        minimum: 1,
        maximum: 20,
      });
    });

    it('takes an optional project workflow name on a run', () => {
      const request = schema('RunRequest');
      const params = { goal: 'Ship it' };
      expect(valueMatchesSchema(request, { params })).toBe(true);
      expect(valueMatchesSchema(request, { name: 'hello', params })).toBe(true);
      expect(
        valueMatchesSchema(request, { name: 'library/hello', params }),
      ).toBe(true);
      for (const name of [
        'library/',
        'library/Hello',
        'library/a/b',
        'Hello',
      ]) {
        expect(valueMatchesSchema(request, { name, params })).toBe(false);
      }
    });

    it('gives a Library run its own order of checks', () => {
      expect(words(spec.info.description)).toMatch(
        /A `library\/<name>` then reads no saved file: with no workflow open it is 409 `no_workflow_open` \(below\), then 404 `not_found` for an entry that is not in the Library and 422 `not_available` for a planned one, and then it goes on to the params below\. Any other `name` that is not the root is 403 `read_only_workflow`/,
      );
    });

    it('gives startRun a 400 example for a bad Library name', () => {
      const response = spec.paths['/api/run']?.['post']?.responses?.['400'] as {
        content: { 'application/json': { examples: Record<string, unknown> } };
      };
      expect(
        response.content['application/json'].examples['badLibraryName'],
      ).toEqual({
        value: { error: 'The workflow name is not valid.', code: 'bad_name' },
      });
    });

    it('runs a ready Library entry as it ships, and refuses the rest', () => {
      const description = spec.paths['/api/run']?.['post']?.description ?? '';
      expect(words(description)).toMatch(
        /A ready entry runs from the text it ships with.*no file is written, the root stays where it is.*A workflow must still be open: with none, a `library\/<name>` is 409 `no_workflow_open` too\..*404 `not_found`, a planned one is 422 `not_available`.*needs it only when the workflow has a `run` check or the repository has tool configuration files\. `fix`, and the question in the terminal of `flow view`, name `library\/<name>`, and a yes records trust under that name/,
      );
    });

    it('takes no empty typed message', () => {
      const request = schema('StageInputRequest');
      expect(valueMatchesSchema(request, { text: 'a' })).toBe(true);
      expect(valueMatchesSchema(request, { text: '' })).toBe(false);
    });

    it('documents root changes and stale-page refusal', () => {
      const description = words(spec.info.description);
      expect(description).toMatch(/A successful Library copy moves the root/);
      expect(description).toMatch(
        /`POST \/api\/run` with another `name` is 403 `read_only_workflow`/,
      );
      expect(description).toMatch(/tells the person to reload/);
      expect(description).toMatch(
        /Version 1\.12\.0 only adds the optional `name` field to `POST \/api\/run`/,
      );
      const forbidden = jsonBodyOf(spec, 'POST /api/run', '403');
      expect(namedExample(forbidden, 'readOnly')).toMatchObject({
        code: 'read_only_workflow',
        error: expect.stringMatching(/Reload the page/),
      });
    });

    it('names the five harnesses, the two ACP ones that flow run records and one for tests', () => {
      expect(schema('Harness')['enum']).toEqual([
        'kiro-cli',
        'claude',
        'kiro-cli-acp',
        'claude-acp',
        'fake',
      ]);
      expect(String(schema('Harness')['description'])).toMatch(
        /`kiro-cli-acp` and\s+`claude-acp` run it through an ACP adapter/,
      );
      expect(String(schema('Harness')['description'])).toMatch(
        /`fake` is for tests only/,
      );
    });

    it('says that version 1.28.0 only adds the two ACP harness names', () => {
      expect(words(spec.info.description)).toMatch(
        /Version 1\.28\.0 only adds two values to `Harness`: `kiro-cli-acp` and `claude-acp`, the names that `konductor flow run` records for a run whose stages go through an ACP adapter\./,
      );
    });

    it('has the reasons of a blocked stage, each described', () => {
      expect(schema('StageReason')['enum']).toEqual(REASONS);
      for (const reason of REASONS) {
        expect(spec.info.description, reason).toMatch(
          new RegExp(`^\\s*- \`${reason}\`: `, 'm'),
        );
      }
    });

    it('gives every stage of a run its kind', () => {
      const stage = schema('RunStage');
      expect(stage['required']).toContain('kind');
      expect(
        valueMatchesSchema(stage, { status: 'running', outputs: [] }),
      ).toBe(false);
    });

    it('gives a blocked stage a reason, and no other stage one', () => {
      const stage = schema('RunStage');
      const ok = [
        { kind: 'agent', status: 'blocked', reason: 'TIMEOUT', outputs: [] },
        { kind: 'agent', status: 'passed', outputs: [] },
        { kind: 'agent', status: 'pending', outputs: [] },
        { kind: 'agent', status: 'running', outputs: [] },
      ];
      const bad = [
        { kind: 'agent', status: 'blocked', outputs: [] },
        { kind: 'agent', status: 'blocked', reason: 'OOPS', outputs: [] },
        { kind: 'agent', status: 'passed', reason: 'TIMEOUT', outputs: [] },
        { kind: 'agent', status: 'running', reason: 'TIMEOUT', outputs: [] },
      ];
      for (const value of ok) {
        expect(valueMatchesSchema(stage, value), JSON.stringify(value)).toBe(
          true,
        );
      }
      for (const value of bad) {
        expect(valueMatchesSchema(stage, value), JSON.stringify(value)).toBe(
          false,
        );
      }
    });

    it('passes a stage on evidence, and links the specification for it', () => {
      const description = words(spec.info.description);
      expect(description).toMatch(
        /A stage passes on evidence, not on the exit status of its session/,
      );
      expect(description).toMatch(
        /\(\.\.\/\.\.\/docs\/design\/workflows-spec\.md#stage-result\)/,
      );
      expect(description).not.toMatch(/is `passed` when its session ends/);
    });

    it('covers a run started by any process in the workspace', () => {
      const description = words(spec.info.description);
      expect(description).toMatch(
        /`already_running` covers a run started by any process in the workspace/,
      );
    });

    it('checks the params and trust after the workflow, and before the active run and the harness', () => {
      const description = words(spec.info.description);
      expect(description).toMatch(
        /after the body, a malformed `name` is 400 `bad_name`\. A `library\/<name>` then reads no saved file.*Any other `name` that is not the root is 403 `read_only_workflow`, and then the server reads the saved file, so its remaining order is 404 for the file, then 422 `invalid_workflow`, then the params against the declaration, as 422 `bad_params`: first a param the workflow does not declare, then a param it declares as `required` with neither a value in the call nor a `default`, then a rendered stage prompt over 102400 bytes\. After the params come 409 `trust_required`, then 409 `already_running`, then 409 `harness_unavailable`/,
      );
      const run = spec.paths['/api/run']?.['post']?.responses?.['409'];
      const text = words(
        (run as unknown as { description: string }).description,
      );
      expect(text).toMatch(
        /`trust_required`.*`already_running`.*`harness_unavailable`/,
      );
      expect(text).toMatch(/in this order/);
    });

    it('has a trust answer whose fix holds the exact command and nothing else in backticks', () => {
      const body = jsonBodyOf(spec, 'POST /api/run', '409');
      const { fix } = namedExample(body, 'untrusted') as { fix: string };
      const quoted = [...fix.matchAll(/`([^`]*)`/g)].map((match) => match[1]);
      expect(quoted).toEqual(['konductor flow trust hello']);
      expect(namedExample(body, 'untrusted')['code']).toBe('trust_required');
    });

    it('ends the trust of a workflow with any save that changes its bytes', () => {
      const description = words(spec.info.description);
      expect(description).toMatch(
        /no call of this contract grants trust or moves a trust record\. A person can confirm in the terminal of `konductor flow view`, which asks when a Run needs it and has a terminal\. The page cannot answer that question/,
      );
      expect(description).not.toMatch(/never grants it/);
      expect(description).toMatch(
        /A save that changes the bytes of the workflow ends its trust/,
      );
      expect(description).toMatch(/a prompt, a param/);
      expect(description).not.toMatch(/changes the `agent` of a stage, or/);
    });

    it('has no operation that grants trust', () => {
      const paths = Object.keys(spec.paths).join(' ');
      expect(paths).not.toMatch(/trust/);
      expect(words(spec.info.description)).toMatch(
        /no operation that grants trust/,
      );
    });

    it('has an answer for a missing claude as well as for kiro-cli', () => {
      const body = jsonBodyOf(spec, 'POST /api/run', '409');
      expect(namedExample(body, 'missingClaude')).toMatchObject({
        code: 'harness_unavailable',
      });
      expect(namedExample(body, 'missingHarness')).toMatchObject({
        code: 'harness_unavailable',
      });
    });
  });

  describe('the checks themselves', () => {
    it('accepts a running run between two stages', () => {
      const [answer] = valuesFor(
        cases,
        spec.components.schemas['RunStatusResponse']!,
      );
      const between = {
        ...(answer!['run'] as Record<string, unknown>),
        order: ['write'],
        stages: { write: { status: 'passed' } },
      };
      expect(runProblems(between)).toEqual([]);
    });

    it('rejects an example that does not match its schema', () => {
      const run = spec.components.schemas['Run']!;
      expect(valueMatchesSchema(run, { run_id: 'not-a-run-id' })).toBe(false);
    });

    it('rejects a time that is not UTC to the whole second', () => {
      const timestamp = spec.components.schemas['Timestamp']!;
      expect(valueMatchesSchema(timestamp, '2026-10-24T04:12:05Z')).toBe(true);
      expect(valueMatchesSchema(timestamp, '2026-10-24T06:12:05+02:00')).toBe(
        false,
      );
      expect(valueMatchesSchema(timestamp, '2026-10-24T04:12:05.250Z')).toBe(
        false,
      );
    });

    it('finds a diagnostic that points at the wrong place', () => {
      const text = 'name: hello\nowner: me\n';
      const d = { line: 2, column: 1, end_line: 2, end_column: 6 };
      expect(textBetween(text, d)).toBe('owner');
      expect(textBetween(text, { ...d, column: 2 })).not.toBe('owner');
    });

    it('rejects a passed run that has an exit code of 1', () => {
      const [answer] = valuesFor(
        cases,
        spec.components.schemas['RunStatusResponse']!,
      );
      const passed = { ...(answer!['run'] as object), status: 'passed' };
      const run = spec.components.schemas['Run']!;
      expect(valueMatchesSchema(run, { ...passed, exit_code: 1 })).toBe(false);
    });

    it('finds a check answer whose counts are wrong', () => {
      const [answer] = valuesFor(
        cases,
        spec.components.schemas['CheckResponse']!,
      );
      expect(checkResponseProblems({ ...answer!, errors: 3 })).toContain(
        'errors',
      );
    });

    it('finds a run whose order is not its stages', () => {
      const [answer] = valuesFor(
        cases,
        spec.components.schemas['RunStatusResponse']!,
      );
      const run = { ...(answer!['run'] as object), order: ['review', 'other'] };
      expect(runProblems(run as Record<string, unknown>)).toContain('order');
    });
  });
});
