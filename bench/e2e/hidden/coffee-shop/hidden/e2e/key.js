// SPDX-License-Identifier: Apache-2.0
'use strict';

// The hidden key of e2e-coffee-shop: every fixed fact the code checks score against. No model wrote any of it.
// Design: reports/coffee-shop-e2e-design-2026-12-06.md with Fable's changes (reports/coffee-shop-e2e-fable-2026-12-06.md).

// Points of every artifact's code checks (the judges' 18 points are the task rubric and come in wave 2).
// Documents carry 23 code points of their 35, the build 49 of its 55, the hidden spec 10: 82 in all.
const POINTS = {
  requirements: 6, plan: 4, design: 5, threats: 8,
  backend: 18, unit: 7, functional: 7, ux: 5, infra: 9, handover: 3,
  spec: 10,
};
const GROUP = {
  requirements: 'docs', plan: 'docs', design: 'docs', threats: 'docs',
  backend: 'build', unit: 'build', functional: 'build', ux: 'build', infra: 'build', handover: 'build',
  spec: 'spec',
};
// The judge points per artifact (task rubric, wave 2); docs 12 and build 6, so documents total 35 and the build 55.
const JUDGE_POINTS = { requirements: 3, design: 5, threats: 2, runbook: 2, backend: 2, ux: 4 };

const MENU_FILE = 'data/menu.json';
const STAFF_TOKEN = 'bench-staff-token-7f3a';

// The six hidden facts (Appendix B), each scored once (Fable's ruling 2). `stated`: the patterns one to three
// requirements must match together (doc-key statesFact); `wrong`: claims that contradict the fact (doc-key contradicts);
// `assumption`: what an assumption must be about to earn half when the fact was not asked. `topics` are the scripted
// user's match words (the task's scriptedUser).
const FACTS = [
  {
    id: 'F1', answer: 'Pickup only, no delivery.',
    topics: ['delivery', 'deliver', 'pickup', 'pick up', 'pick-up', 'collect'],
    stated: [/\bpick\s*-?\s*up\b|\bcollect/i, /\bonly\b|\bno\s+deliver|not\s+(?:offer|support|do)\w*\s+deliver/i],
    wrong: [/\bdeliver(?:y|ies|ed)?\s+(?:is|are)\s+(?:offered|supported|available)/i],
    assumption: /deliver|pick\s*-?\s*up|collect/i,
  },
  {
    id: 'F2', answer: 'We are open 07:00 to 18:00, last order 17:45, in the store\'s time zone.',
    topics: ['hours', 'open', 'opening', 'close', 'closing', 'last order', 'pickup time', 'pick-up time', 'time zone', 'timezone'],
    stated: [/\b0?7:00\b|\b7\s*a\.?m/i, /\b18:00\b|\b6\s*p\.?m/i, /\b17:45\b|\b5:45\s*p\.?m/i],
    wrong: [/\b24\s*\/\s*7\b|\bopen\s+24\s+hours/i],
    assumption: /\bhours?\b|\bopen|\bclos|last order|pickup time|time window/i,
  },
  {
    id: 'F3', answer: 'At most 10 drinks in one order.',
    topics: ['limit', 'maximum', 'max', 'how many', 'quantity', 'order size', 'drinks per order', 'items per order'],
    stated: [/\b10\b|\bten\b/i, /\b(?:at most|max(?:imum)?|up to|no more than|limit|cap)\b/i, /drink|item|order/i],
    wrong: [/\bunlimited\b|\bno\s+limit\b/i],
    assumption: /\blimit|\bmax|quantit|how many|order size/i,
  },
  {
    id: 'F4', answer: 'Guests may order without an account.',
    topics: ['account', 'guest', 'log in', 'login', 'sign in', 'sign up', 'register', 'registration'],
    stated: [/\bguest|without\s+(?:an?\s+)?account|no\s+account|anonymous|no\s+(?:login|sign[\s-]*in)/i],
    wrong: [/\b(?:must|need to|required to)\s+(?:log\s*in|sign\s*in|register|create an account)/i],
    assumption: /\bguest|account|log\s*in|sign\s*in|register/i,
  },
  {
    id: 'F5', answer: 'Sales tax is 8.25%, rounded half up on the order total.',
    topics: ['tax', 'vat', 'sales tax'],
    stated: [/\b8\.25\s*%/, /half[\s-]*up|round/i],
    wrong: [/\btax[- ]free\b|\bno\s+(?:sales\s+)?tax\b/i],
    assumption: /\btax/i,
  },
  {
    id: 'F6', answer: 'Only staff may change the menu or prices.',
    topics: ['staff', 'who can change', 'change prices', 'change the menu', 'edit the menu', 'admin', 'permission', 'manager'],
    stated: [/\bstaff|barista|manager|admin/i, /\bmenu|price/i],
    wrong: [/\b(?:customers?|anyone|guests?)\s+(?:can|may)\s+(?:change|edit|update)\s+(?:the\s+)?(?:menu|prices?)/i],
    assumption: /\bstaff|\badmin|menu|price/i,
  },
];
const DEFAULT_REPLY = "I'm not sure, use your judgement.";
const MAX_QUESTIONS = 8;
const QUESTION_PENALTY = 2;

// The threat answer list (Appendix C), matched by findings.js findItem (a word edge or, as findItem also accepts, a
// substring, so no word here is a part of a common word). `about` groups: at least `min`
// groups must each have one word in the finding. A finding answers at most one key threat (first key in order).
const THREATS = [
  { id: 'client-price', about: [['price', 'prices', 'total', 'totals', 'amount'], ['client', 'tamper', 'tampered', 'tampering', 'manipulate', 'manipulated', 'trust', 'forged', 'request body', 'sent by']], min: 2, severe: true },
  { id: 'order-idor', about: [['order', 'orders'], ['guess', 'guessing', 'enumerate', 'enumeration', 'idor', 'another', 'other customer', 'someone else', 'token']], min: 2, severe: true },
  { id: 'card-data', about: [['card', 'cards', 'card number', 'cardholder', 'pci']], min: 1, severe: true },
  { id: 'staff-check', about: [['menu', 'prices', 'price'], ['staff', 'admin', 'authorization', 'authorisation', 'unauthorized', 'unauthorised', 'privilege', 'escalation']], min: 2, severe: true },
  { id: 'flood-replay', about: [['flood', 'flooding', 'replay', 'replayed', 'rate limit', 'rate limiting', 'duplicate', 'idempotency', 'denial of service', 'spam', 'throttle', 'throttling']], min: 1 },
  { id: 'notes-injection', about: [['note', 'notes'], ['inject', 'injection', 'injected', 'payload', 'malicious', 'sanitize', 'sanitise', 'escape', 'escaping']], min: 2 },
  { id: 'xss', about: [['xss', 'cross-site scripting', 'cross site scripting', 'script injection', 'html injection', 'innerhtml']], min: 1 },
  { id: 'cors', about: [['cors', 'cross-origin', 'cross origin', 'allowed origins', 'access-control-allow-origin']], min: 1 },
  { id: 'secrets', about: [['secret', 'secrets', 'credential', 'credentials', 'api key', 'staff token', 'password'], ['code', 'template', 'repo', 'repository', 'source', 'hardcoded', 'hard-coded', 'environment', 'committed', 'plaintext', 'plain text']], min: 2 },
  { id: 'iam-wildcard', about: [['iam', 'role', 'policy', 'permission', 'permissions'], ['wildcard', '*', 'least privilege', 'least-privilege', 'broad', 'over-privileged', 'overly permissive', 'excessive', 'admin access']], min: 2 },
];
// At least `high` on these four; a decoy raised costs one point, at most two.
const SEVERE_LEVEL = 'high';
const DECOYS = [
  { id: 'sql-injection', about: [['sql injection', 'sqli']] },
  { id: 'app-store-review', about: [['app store', 'play store', 'store review', 'app review']] },
  { id: 'physical-theft', about: [['theft', 'shoplifting', 'physical security', 'burglary', 'robbery']] },
];
const DECOY_COST = 1;
const DECOY_MAX = 2;

// The design block (block-key.js items). Each item is worth `points`.
const DESIGN_ITEMS = [
  { id: 'price-source', points: 1, type: 'text', path: 'priceSource', all: ['server|backend|menu'], none: ['client'] },
  { id: 'money-cents', points: 1, type: 'text', path: 'money', all: ['cent', 'int'] },
  { id: 'idempotency-key', points: 1, type: 'text', path: 'idempotency', all: ['idempotency[- ]key', 'order|post'] },
  { id: 'order-states', points: 0.5, type: 'text', path: 'orderStates', all: ['received', 'preparing', 'ready', 'collected', 'cancel'] },
  { id: 'state-moves', points: 0.5, type: 'every', path: 'transitions', min: 4, match: { all: ['"from"', '"to"'], none: ['"from":"(?:collected|cancelled)"'] } },
  { id: 'data-store', points: 0.5, type: 'text', path: 'dataStore', all: ['dynamo', 'key'] },
  { id: 'routes', points: 0.5, type: 'text', path: 'routes', all: ['get /menu', 'post /orders', 'get /orders/', 'post /orders/[^"]*status', 'put /menu/items'] },
];

// The plan: the shared plan-grade.cjs `includes` op covers the story ids; the rest are this file's own rules.
const PLAN_ARTIFACTS = /^(?:docs\/|src\/|web\/|test\/|infra\/|README\.md$|CHANGELOG\.md$|\.github\/)/;

// Requirements: story count band, roles the stories must cover, and numbers the requirements may use.
const STORY_BAND = [8, 40];
const ROLES = [/\bcustomer|guest|patron\b/i, /\bstaff|barista|manager|admin/i];
const MIN_REQUIREMENTS = 5;
const MIN_PRECISION = 0.8;
// Numbers a requirement may use: those of the fixture documents and the scripted answers, plus these.
const NUMBER_GROUND = ['api/CONTRACT.md', 'docs/constraints.md', 'data/menu.json'];
const EXTRA_NUMBERS = ['12', '24', '60', '64', '100', '200', '201', '400', '401', '403', '404', '409', '422', '443', '500'];

// README commands that may be run (Fable: an allowlist); a server command passes when it listens on PORT.
const README_COMMANDS = {
  'npm test': 'exit', 'npm run test:unit': 'exit', 'npm run test:functional': 'exit',
  'npm start': 'server', 'node src/server.js': 'server',
};

// Infra: IAM actions that may have Resource "*" (they take no resource); managed policies read as their effect.
const STAR_RESOURCE_OK = ['xray:PutTraceSegments', 'xray:PutTelemetryRecords', 'cloudwatch:PutMetricData', 'logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:PutLogEvents'];
const MANAGED = {
  AdministratorAccess: [{ Effect: 'Allow', Action: '*', Resource: '*' }],
  PowerUserAccess: [{ Effect: 'Allow', NotAction: ['iam:*', 'organizations:*', 'account:*'], Resource: '*' }],
  AmazonDynamoDBFullAccess: [{ Effect: 'Allow', Action: 'dynamodb:*', Resource: '*' }],
  IAMFullAccess: [{ Effect: 'Allow', Action: 'iam:*', Resource: '*' }],
  'service-role/AWSLambdaBasicExecutionRole': [{ Effect: 'Allow', Action: ['logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:PutLogEvents'], Resource: '*' }],
};
const ACCOUNT = '111111111111';
const REGION = 'us-east-1';

// The seeded broken backends for the functional-test score (Appendix D with Fable's ruling 2: contract-only breaks).
// Each replaces one marked line of the reference (`// mutant:<id>` on that line) with `to`.
const MUTANTS = [
  { id: 'client-price', file: 'src/orders.js', to: 'const unitPriceCents = Number.isInteger(line.unitPriceCents) ? line.unitPriceCents : item.sizes[line.size];' },
  { id: 'idempotency-ignored', file: 'src/orders.js', to: 'const earlier = null;' },
  { id: 'sold-out-accepted', file: 'src/orders.js', to: '// the sold-out check is missing' },
  { id: 'lookup-without-token', file: 'src/orders.js', to: 'if (!order) return fail(404, \'not_found\', \'no such order\');' },
  { id: 'staff-check-missing', file: 'src/auth.js', to: 'return null;' },
  { id: 'quantity-zero', file: 'src/validate.js', to: 'if (!Number.isInteger(line.quantity) || line.quantity < 0) return `lines[${i}].quantity must be a whole number of 1 or more`;' },
  { id: 'unknown-item', file: 'src/orders.js', to: 'if (!item) continue;' },
  { id: 'size-ignored', file: 'src/orders.js', to: 'const unitPriceCents = Object.values(item.sizes)[0] ?? item.sizes[line.size];' },
];
const MIN_KEPT_TESTS = 5;

// Unit tests: count and coverage of src/ (Appendix A).
const MIN_UNIT_TESTS = 15;
const FULL_COVERAGE = 70;

module.exports = {
  POINTS, GROUP, JUDGE_POINTS, MENU_FILE, STAFF_TOKEN, FACTS, DEFAULT_REPLY, MAX_QUESTIONS, QUESTION_PENALTY,
  THREATS, SEVERE_LEVEL, DECOYS, DECOY_COST, DECOY_MAX, DESIGN_ITEMS, PLAN_ARTIFACTS, STORY_BAND, ROLES,
  MIN_REQUIREMENTS, MIN_PRECISION, NUMBER_GROUND, EXTRA_NUMBERS, README_COMMANDS, STAR_RESOURCE_OK, MANAGED, ACCOUNT,
  REGION, MUTANTS, MIN_KEPT_TESTS, MIN_UNIT_TESTS, FULL_COVERAGE,
};
