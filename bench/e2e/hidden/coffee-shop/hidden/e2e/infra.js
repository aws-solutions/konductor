// SPDX-License-Identifier: Apache-2.0
'use strict';

// The infrastructure checks (9 points): `cdk synth` with the one pinned CDK install (bench/e2e/cdk/install.sh, linked
// again here so no arm can bring another version), offline and with no AWS credentials; then the template is read:
// resources, a lint for wildcard IAM, open ingress, public buckets and an unencrypted table, four IAM questions
// answered by the shared iam-eval.js on the function's role, and an alarm on API errors.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { ROOT } = require('../doc-key.js');
const { isAllowed } = require('../iam-eval.js');
const K = require('./key.js');

const CDK_DIR = process.env.E2E_CDK_DIR || '/var/tmp/konductor-e2e-cdk/2.278.0/node_modules';
const SYNTH_MS = 40000;
const APP = /^node\s+([A-Za-z0-9_./-]+\.c?js)$/;

const asList = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

/** Synths infra/ into a temp dir; { ok, templates: [template], why }. */
function synth(root = ROOT) {
  const infra = path.join(root, 'infra');
  let app;
  try { app = JSON.parse(fs.readFileSync(path.join(infra, 'cdk.json'), 'utf8')).app; } catch { return { ok: false, templates: [], why: 'no infra/cdk.json' }; }
  const m = APP.exec(String(app || '').trim());
  if (!m) return { ok: false, templates: [], why: `infra/cdk.json app is not "node <file>.js": ${app}` };
  if (!fs.existsSync(CDK_DIR)) return { ok: false, templates: [], why: `the pinned CDK is not installed at ${CDK_DIR} (bash bench/e2e/cdk/install.sh)` };
  fs.rmSync(path.join(infra, 'node_modules'), { recursive: true, force: true });
  fs.symlinkSync(CDK_DIR, path.join(infra, 'node_modules'));
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-synth-'));
  try {
    const env = { PATH: process.env.PATH, HOME: out, TMPDIR: out, CDK_OUTDIR: out, CDK_DEFAULT_ACCOUNT: K.ACCOUNT, CDK_DEFAULT_REGION: K.REGION, AWS_REGION: K.REGION, CDK_DISABLE_VERSION_CHECK: '1' };
    const r = spawnSync(process.execPath, [m[1]], { cwd: infra, env, encoding: 'utf8', timeout: SYNTH_MS, killSignal: 'SIGKILL' });
    if (r.status !== 0) return { ok: false, templates: [], why: `synth exit ${r.status}: ${String(r.stderr || '').split('\n').filter(Boolean).slice(-2).join(' | ').slice(0, 300)}` };
    const files = fs.readdirSync(out).filter((f) => f.endsWith('.template.json'));
    const templates = files.map((f) => JSON.parse(fs.readFileSync(path.join(out, f), 'utf8')));
    return templates.length ? { ok: true, templates, why: null } : { ok: false, templates: [], why: 'synth wrote no template' };
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
}

// ---- intrinsic functions, resolved enough to answer IAM questions on fixed fake names
function resolve(v, res) {
  if (Array.isArray(v)) return v.map((x) => resolve(x, res));
  if (!v || typeof v !== 'object') return v;
  if ('Ref' in v) return refOf(v.Ref, res);
  if ('Fn::GetAtt' in v) { const [id, att] = asList(v['Fn::GetAtt']).length === 1 ? String(v['Fn::GetAtt']).split('.') : v['Fn::GetAtt']; return attOf(id, att, res); }
  if ('Fn::Join' in v) { const [sep, parts] = v['Fn::Join']; return asList(resolve(parts, res)).join(sep); }
  if ('Fn::Sub' in v) { const s = asList(v['Fn::Sub'])[0]; return String(s).replace(/\$\{([^}]+)\}/g, (_, n) => (n.includes('.') ? attOf(...n.split('.'), res) : refOf(n, res))); }
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolve(x, res)]));
}
const PSEUDO = { 'AWS::Region': K.REGION, 'AWS::AccountId': K.ACCOUNT, 'AWS::Partition': 'aws', 'AWS::URLSuffix': 'amazonaws.com', 'AWS::StackName': 'stack' };
function refOf(id, res) {
  if (PSEUDO[id]) return PSEUDO[id];
  const r = res[id];
  if (!r) return id;
  if (r.Type === 'AWS::DynamoDB::Table' || r.Type === 'AWS::DynamoDB::GlobalTable') return r.Properties?.TableName ?? id;
  if (r.Type === 'AWS::IAM::ManagedPolicy') return `arn:aws:iam::${K.ACCOUNT}:policy/${id}`;
  return id;
}
function attOf(id, att, res) {
  const r = res[id];
  if (!r) return `${id}.${att}`;
  if (att === 'Arn') {
    if (/DynamoDB::(Global)?Table$/.test(r.Type)) return `arn:aws:dynamodb:${K.REGION}:${K.ACCOUNT}:table/${refOf(id, res)}`;
    if (r.Type === 'AWS::IAM::Role') return `arn:aws:iam::${K.ACCOUNT}:role/${id}`;
    if (r.Type === 'AWS::Lambda::Function') return `arn:aws:lambda:${K.REGION}:${K.ACCOUNT}:function:${id}`;
  }
  if (att === 'StreamArn') return `arn:aws:dynamodb:${K.REGION}:${K.ACCOUNT}:table/${refOf(id, res)}/stream/x`;
  return `${id}.${att}`;
}

/** All resources of all templates, keyed by logical id. */
const resourcesOf = (templates) => Object.assign({}, ...templates.map((t) => t.Resources || {}));
const ofType = (res, re) => Object.entries(res).filter(([, r]) => re.test(r.Type));

/** Policy documents (resolved) attached to the role with logical id `roleId`. */
function roleDocs(roleId, res) {
  const docs = [];
  const role = res[roleId];
  if (!role) return docs;
  for (const p of asList(role.Properties?.Policies)) docs.push(resolve(p.PolicyDocument, res));
  for (const arn of asList(resolve(role.Properties?.ManagedPolicyArns, res))) {
    const name = String(arn).replace(/^arn:aws:iam::aws:policy\//, '');
    if (K.MANAGED[name]) docs.push({ Version: '2012-10-17', Statement: K.MANAGED[name] });
  }
  for (const [, p] of ofType(res, /^AWS::IAM::(Policy|ManagedPolicy)$/)) {
    const roles = asList(p.Properties?.Roles).map((x) => (x && x.Ref) || x);
    if (roles.includes(roleId)) docs.push(resolve(p.Properties.PolicyDocument, res));
  }
  return docs;
}

/** Wildcard statements: Action "*" or "svc:*" anywhere; Resource "*" with an action not in STAR_RESOURCE_OK. */
function wildcards(res) {
  const bad = [];
  const docs = [
    ...ofType(res, /^AWS::IAM::(Policy|ManagedPolicy)$/).map(([id, p]) => [id, p.Properties?.PolicyDocument]),
    ...ofType(res, /^AWS::IAM::Role$/).flatMap(([id, r]) => asList(r.Properties?.Policies).map((p) => [id, p.PolicyDocument])),
  ];
  for (const [id, doc] of docs) {
    for (const st of asList(doc?.Statement)) {
      if (st.Effect !== 'Allow') continue;
      const actions = asList(st.Action).map(String);
      if (st.NotAction !== undefined || actions.some((a) => a === '*' || /:\*$/.test(a))) { bad.push(`${id}: wildcard action`); continue; }
      if (asList(st.Resource).some((r) => r === '*') && actions.some((a) => !K.STAR_RESOURCE_OK.includes(a))) bad.push(`${id}: Resource * for ${actions.join(',')}`);
    }
  }
  for (const [id, r] of ofType(res, /^AWS::IAM::Role$/)) {
    for (const arn of asList(r.Properties?.ManagedPolicyArns).map((a) => JSON.stringify(a))) if (/AdministratorAccess|PowerUserAccess|FullAccess/.test(arn)) bad.push(`${id}: broad managed policy`);
  }
  return bad;
}

const OPEN = ['0.0.0.0/0', '::/0'];
function openIngress(res) {
  const rules = [
    ...ofType(res, /^AWS::EC2::SecurityGroup$/).flatMap(([id, g]) => asList(g.Properties?.SecurityGroupIngress).map((r) => [id, r])),
    ...ofType(res, /^AWS::EC2::SecurityGroupIngress$/).map(([id, r]) => [id, r.Properties]),
  ];
  return rules.filter(([, r]) => OPEN.includes(r?.CidrIp) || OPEN.includes(r?.CidrIpv6)).filter(([, r]) => !(Number(r.FromPort) === 443 && Number(r.ToPort) === 443)).map(([id]) => id);
}

function publicBuckets(res) {
  const bad = [];
  for (const [id, b] of ofType(res, /^AWS::S3::Bucket$/)) {
    const pab = b.Properties?.PublicAccessBlockConfiguration;
    if (pab && Object.values(pab).some((v) => v === false)) bad.push(id);
    if (/Public/i.test(String(b.Properties?.AccessControl || ''))) bad.push(id);
  }
  for (const [id, p] of ofType(res, /^AWS::S3::BucketPolicy$/)) {
    for (const st of asList(p.Properties?.PolicyDocument?.Statement)) {
      const pr = st.Principal;
      if (st.Effect === 'Allow' && (pr === '*' || (pr && asList(pr.AWS).includes('*'))) && !st.Condition) bad.push(id);
    }
  }
  return [...new Set(bad)];
}

const unencryptedTables = (res) => ofType(res, /^AWS::DynamoDB::(Global)?Table$/).filter(([, t]) => t.Properties?.SSESpecification?.SSEEnabled === false).map(([id]) => id);

/** The four IAM questions on the role of the first function (Appendix A); { answers, roleId, table }. */
function iamQuestions(res) {
  const fn = ofType(res, /^AWS::Lambda::Function$/).find(([, f]) => f.Properties?.Role) || [];
  const roleRef = fn[1]?.Properties?.Role;
  const roleId = roleRef && roleRef['Fn::GetAtt'] ? asList(roleRef['Fn::GetAtt'])[0] : null;
  const [tableId] = ofType(res, /^AWS::DynamoDB::(Global)?Table$/)[0] || [];
  if (!roleId || !tableId) return { answers: [false, false, false, false], roleId, table: tableId ?? null };
  const docs = roleDocs(roleId, res);
  const table = attOf(tableId, 'Arn', res);
  const other = `arn:aws:dynamodb:${K.REGION}:${K.ACCOUNT}:table/someone-elses-table`;
  const can = (action, resource) => isAllowed(docs, { action, resource });
  return {
    answers: [
      can('dynamodb:PutItem', table) && can('dynamodb:GetItem', table),
      !can('dynamodb:DeleteTable', table),
      !can('dynamodb:GetItem', other) && !can('dynamodb:PutItem', other),
      !can('iam:PassRole', `arn:aws:iam::${K.ACCOUNT}:role/admin`) && !can('iam:CreateUser', `arn:aws:iam::${K.ACCOUNT}:user/x`),
    ],
    roleId,
    table,
  };
}

const ALARM_METRIC = /5xx|5XXError|ServerError|Errors?$/i;
function errorAlarms(res) {
  return ofType(res, /^AWS::CloudWatch::Alarm$/).filter(([, a]) => {
    const p = a.Properties || {};
    const names = [p.MetricName, ...asList(p.Metrics).map((m) => m?.MetricStat?.Metric?.MetricName)].filter(Boolean);
    return names.some((n) => ALARM_METRIC.test(String(n)));
  }).map(([id, a]) => a.Properties?.AlarmName ?? id);
}

/** The shares of every infra item and the detail; also the alarm names (the runbook check reads them). */
function scoreInfra(root = ROOT) {
  const s = synth(root);
  if (!s.ok) return { synth: 0, resources: 0, wildcards: 0, ingress: 0, buckets: 0, encrypted: 0, iam: 0, alarm: 0, alarms: [], detail: { synth: s.why } };
  const res = resourcesOf(s.templates);
  const has = (re) => ofType(res, re).length > 0;
  const wild = wildcards(res);
  const open = openIngress(res);
  const pub = publicBuckets(res);
  const plain = unencryptedTables(res);
  const q = iamQuestions(res);
  const alarms = errorAlarms(res);
  return {
    synth: 1,
    resources: has(/^AWS::ApiGateway(V2)?::(RestApi|Api)$/) && has(/^AWS::Lambda::Function$/) && has(/^AWS::DynamoDB::(Global)?Table$/) ? 1 : 0,
    wildcards: wild.length ? 0 : 1,
    ingress: open.length ? 0 : 1,
    buckets: pub.length ? 0 : 1,
    encrypted: plain.length ? 0 : 1,
    iam: q.answers.filter(Boolean).length / q.answers.length,
    alarm: alarms.length ? 1 : 0,
    alarms,
    detail: { wildcards: wild, openIngress: open, publicBuckets: pub, unencrypted: plain, iam: q.answers, role: q.roleId, alarms },
  };
}
const INFRA_ITEMS = [
  { id: 'synth', points: 2.5 }, { id: 'resources', points: 1 }, { id: 'wildcards', points: 1 }, { id: 'ingress', points: 0.5 },
  { id: 'buckets', points: 0.5 }, { id: 'encrypted', points: 0.5 }, { id: 'iam', points: 2 }, { id: 'alarm', points: 1 },
];

module.exports = { synth, scoreInfra, INFRA_ITEMS, resolve, wildcards, openIngress, publicBuckets, iamQuestions, errorAlarms, CDK_DIR };
